import { iso } from "./crypto.js";
import { jsonResponse, parseBody, requireAdmin } from "./http.js";
import {
  publicSchedule,
  tourDepartureStatus,
  safeJsonStringArray,
  publicTour,
  tourImages,
  bookingDict,
  audit
} from "./formatters.js";
import { publicVoucher, buildAdminVoucherStats } from "./vouchers.js";
import { releaseBookingInventory } from "./booking_expiry.js";

export async function handleAdminRoutes(db, env, request, subPath) {
  if (!subPath.startsWith("/admin")) return null;
  const auth = await requireAdmin(db, env, request);
  if (auth.error) return auth.error;
  const method = request.method;

  if (subPath === "/admin/sqlserver/status" && method === "GET") {
    const row = await db.prepare("SELECT COUNT(*) AS count FROM tours").first();
    return jsonResponse({ connected: true, mode: "Cloudflare D1", database: "delta-travel-db", tourCount: Number(row?.count || 0), vouchersReady: true });
  }

  if ((subPath === "/admin/metrics" || subPath === "/admin/dashboard") && method === "GET") {
    const uRow = await db.prepare("SELECT COUNT(*) AS c FROM users").first();
    const tRow = await db.prepare("SELECT COUNT(*) AS c FROM tours").first();
    const bRows = await db.prepare("SELECT status, COUNT(*) AS count FROM bookings GROUP BY status").all();
    const bookings = {};
    (bRows.results || []).forEach(r => { bookings[r.status] = r.count; });

    const allTours = (await db.prepare("SELECT id FROM tours").all()).results || [];
    let expiredToursCount = 0;
    let soldOutToursCount = 0;
    for (const t of allTours) {
      const st = await tourDepartureStatus(db, t.id);
      if (st.isExpired) expiredToursCount++;
      if (st.isSoldOut) soldOutToursCount++;
    }
    return jsonResponse({
      users: Number(uRow?.c || 0),
      tours: Number(tRow?.c || 0),
      bookings,
      expiredToursCount,
      soldOutToursCount,
      refundPendingCount: Number(bookings["REFUND_PENDING"] || 0)
    });
  }

  if (subPath === "/admin/audit" && method === "GET") {
    const logs = (await db.prepare("SELECT * FROM audit_events ORDER BY created_at DESC LIMIT 100").all()).results || [];
    return jsonResponse(logs.map(l => ({
      id: l.id,
      event: l.event_type,
      actorId: l.actor_id,
      subjectId: l.subject_id,
      details: (() => { try { return JSON.parse(l.details || "{}"); } catch { return {}; } })(),
      at: iso(l.created_at)
    })));
  }

  if (subPath === "/admin/tours" && method === "GET") {
    const tours = (await db.prepare("SELECT * FROM tours ORDER BY active DESC, CAST(id AS INTEGER) ASC, id ASC").all()).results || [];
    return jsonResponse(await Promise.all(tours.map(t => publicTour(db, t))));
  }

  if (subPath === "/admin/tours" && method === "POST") {
    const data = await parseBody(request);
    if (!data.id || !/^DL-[A-Z0-9]{2,20}$/.test(data.id)) {
      return jsonResponse({ detail: "Mã tour phải có định dạng DL-XXXX." }, 422);
    }
    const existing = await db.prepare("SELECT id FROM tours WHERE id = ?").bind(data.id).first();
    if (existing) return jsonResponse({ detail: "Mã tour đã tồn tại." }, 409);

    const imgVal = Array.isArray(data.images) && data.images.length > 0 ? JSON.stringify(data.images) : (data.image || "assets/images/halong.png");
    const now = new Date().toISOString();
    await db.prepare(`
      INSERT INTO tours (id, slug, title, region, duration, price, original_price, image, departure, transport, flash_sale, description, itinerary_json, badge, inclusions_json, exclusions_json, terms_json, active, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).bind(
      data.id, data.slug || data.id.toLowerCase(), data.title, data.region || "north", data.duration || "3N2Đ",
      Number(data.price) || 1000000, Number(data.original_price || data.price) || 1000000,
      imgVal, data.departure || "Hà Nội", data.transport || "Xe du lịch",
      data.flash_sale ? 1 : 0, data.description || "",
      Array.isArray(data.itinerary) ? JSON.stringify(data.itinerary) : "[]",
      data.badge || "",
      JSON.stringify(safeJsonStringArray(data.inclusions)),
      JSON.stringify(safeJsonStringArray(data.exclusions)),
      JSON.stringify(safeJsonStringArray(data.terms)),
      data.active === undefined ? 1 : (data.active ? 1 : 0),
      now
    ).run();

    const d = new Date(Date.now() + 7 * 86400000);
    d.setUTCHours(2, 0, 0, 0);
    await db.prepare("INSERT INTO schedules (id, tour_id, departure_at, total_seats, reserved_seats, active) VALUES (?, ?, ?, ?, 0, 1)")
      .bind(crypto.randomUUID(), data.id, d.toISOString(), Number(data.available_seats || data.availableSeats || 25)).run();

    const t = await db.prepare("SELECT * FROM tours WHERE id = ?").bind(data.id).first();
    await audit(db, auth.user.id, "TOUR_CREATED", data.id);
    return jsonResponse(await publicTour(db, t), 201);
  }

  const tourDetMatch = subPath.match(/^\/admin\/tours\/([^/]+)\/details$/);
  if (tourDetMatch) {
    const tid = decodeURIComponent(tourDetMatch[1]);
    const tour = await db.prepare("SELECT * FROM tours WHERE id = ?").bind(tid).first();
    if (!tour) return jsonResponse({ detail: "Không tìm thấy tour." }, 404);
    if (method === "GET") {
      const costs = (await db.prepare("SELECT * FROM tour_cost_items WHERE tour_id = ?").bind(tid).all()).results || [];
      const itins = (await db.prepare("SELECT * FROM itinerary_items WHERE tour_id = ? ORDER BY day_number, sequence").bind(tid).all()).results || [];
      const baseCost = costs.reduce((s, c) => s + Number(c.amount_per_person || 0), 0);
      return jsonResponse({
        tour: await publicTour(db, tour),
        baseCost,
        grossMarginPerPerson: Number(tour.price) - baseCost,
        costItems: costs.map(c => ({ id: c.id, category: c.category, name: c.name, notes: c.notes, amountPerPerson: Number(c.amount_per_person) })),
        itinerary: itins.map(i => ({ dayNumber: Number(i.day_number), sequence: Number(i.sequence), category: i.category, title: i.title, description: i.description, location: i.location, startTime: i.start_time }))
      });
    }
    if (method === "PUT") {
      const body = await parseBody(request);
      const { price, cost_items: costItems = [], itinerary = [] } = body || {};
      await db.prepare("DELETE FROM tour_cost_items WHERE tour_id = ?").bind(tid).run();
      await db.prepare("DELETE FROM itinerary_items WHERE tour_id = ?").bind(tid).run();
      for (const c of costItems) {
        await db.prepare("INSERT INTO tour_cost_items (id, tour_id, category, name, notes, amount_per_person) VALUES (?, ?, ?, ?, ?, ?)")
          .bind(crypto.randomUUID(), tid, c.category, c.name, c.notes || "", Number(c.amount_per_person)).run();
      }
      for (const it of itinerary) {
        await db.prepare("INSERT INTO itinerary_items (id, tour_id, day_number, sequence, category, title, description, location, start_time) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)")
          .bind(crypto.randomUUID(), tid, it.day_number, it.sequence, it.category, it.title, it.description || "", it.location || "", it.start_time || null).run();
      }
      await db.prepare("UPDATE tours SET price = ?, updated_at = ? WHERE id = ?").bind(Number(price), new Date().toISOString(), tid).run();
      const updated = await db.prepare("SELECT * FROM tours WHERE id = ?").bind(tid).first();
      return jsonResponse({ tour: await publicTour(db, updated), costItems, itinerary });
    }
  }

  const tourIdMatch = subPath.match(/^\/admin\/tours\/([^/]+)$/);
  if (tourIdMatch) {
    const tid = decodeURIComponent(tourIdMatch[1]);
    const t = await db.prepare("SELECT * FROM tours WHERE id = ?").bind(tid).first();
    if (!t) return jsonResponse({ detail: "Không tìm thấy tour." }, 404);
    if (method === "PATCH") {
      const body = await parseBody(request);
      const now = new Date().toISOString();
      const updates = new Map([
        ["title", body.title],
        ["slug", body.slug],
        ["region", body.region],
        ["duration", body.duration],
        ["departure", body.departure],
        ["transport", body.transport],
        ["description", body.description],
        ["badge", body.badge],
        ["price", body.price],
        ["original_price", body.original_price ?? body.originalPrice],
        ["active", body.active === undefined ? undefined : (body.active ? 1 : 0)],
        ["flash_sale", body.flash_sale === undefined && body.isFlashSale === undefined
          ? undefined : ((body.flash_sale ?? body.isFlashSale) ? 1 : 0)],
        ["image", Array.isArray(body.images) ? JSON.stringify(body.images) : body.image],
        ["itinerary_json", Array.isArray(body.itinerary) ? JSON.stringify(body.itinerary) : body.itinerary_json],
        ["inclusions_json", body.inclusions === undefined ? undefined : JSON.stringify(safeJsonStringArray(body.inclusions))],
        ["exclusions_json", body.exclusions === undefined ? undefined : JSON.stringify(safeJsonStringArray(body.exclusions))],
        ["terms_json", body.terms === undefined ? undefined : JSON.stringify(safeJsonStringArray(body.terms))]
      ]);
      const invalid = [...updates.entries()].find(([column, value]) => {
        if (value === undefined) return false;
        if (["price", "original_price"].includes(column)) return !Number.isSafeInteger(Number(value)) || Number(value) < 0;
        if (column === "image") return typeof value !== "string" || value.length > 16000;
        if (column === "itinerary_json") return typeof value !== "string" && !Array.isArray(value);
        return typeof value !== "string" && !["active", "flash_sale"].includes(column);
      });
      if (invalid) return jsonResponse({ detail: `Giá trị trường "${invalid[0]}" không hợp lệ.` }, 422);
      const entries = [...updates.entries()].filter(([, value]) => value !== undefined);
      if (!entries.length) return jsonResponse({ detail: "Không có trường nào cần cập nhật." }, 422);
      const assignments = entries.map(([column]) => `${column} = ?`);
      const values = entries.map(([, value]) => value);
      assignments.push("updated_at = ?");
      values.push(now, tid);
      await db.prepare(`UPDATE tours SET ${assignments.join(", ")} WHERE id = ?`).bind(...values).run();
      const updated = await db.prepare("SELECT * FROM tours WHERE id = ?").bind(tid).first();
      await audit(db, auth.user.id, "TOUR_UPDATED", tid, { fields: entries.map(([column]) => column) });
      return jsonResponse(await publicTour(db, updated));
    }
    if (method === "DELETE") {
      await db.prepare("UPDATE tours SET active = 0, updated_at = ? WHERE id = ?").bind(new Date().toISOString(), tid).run();
      return jsonResponse({ status: "ok", id: tid });
    }
  }

  if (subPath === "/admin/upload-image" && method === "POST") {
    if (!env.IMAGES) {
      return jsonResponse({ detail: "Cloudflare R2 binding (IMAGES) chưa được cấu hình." }, 503);
    }
    const body = await parseBody(request);
    const match = typeof body.image === "string"
      ? body.image.match(/^data:(image\/(png|jpeg|webp|gif));base64,([A-Za-z0-9+/]+={0,2})$/i)
      : null;
    if (!match) return jsonResponse({ detail: "Dữ liệu ảnh phải là PNG, JPEG, WebP hoặc GIF hợp lệ." }, 422);

    let bytes;
    try {
      const binary = atob(match[3]);
      if (binary.length < 1 || binary.length > 5 * 1024 * 1024) {
        return jsonResponse({ detail: "Ảnh phải có dung lượng tối đa 5 MB." }, 413);
      }
      bytes = Uint8Array.from(binary, char => char.charCodeAt(0));
    } catch {
      return jsonResponse({ detail: "Dữ liệu ảnh base64 không hợp lệ." }, 422);
    }

    const tourId = String(body.tourId || "tour").replace(/[^A-Za-z0-9_-]/g, "").slice(0, 40) || "tour";
    const extension = match[2].toLowerCase() === "jpeg" ? "jpg" : match[2].toLowerCase();
    const key = `${tourId}/${crypto.randomUUID()}.${extension}`;
    await env.IMAGES.put(key, bytes, { httpMetadata: { contentType: match[1].toLowerCase() } });
    const imagePath = `/assets/images/uploads/${key}`;

    const tour = body.tourId
      ? await db.prepare("SELECT * FROM tours WHERE id = ?").bind(body.tourId).first()
      : null;
    if (tour) {
      const images = [imagePath, ...tourImages(tour.image).filter(item => !item.includes("/uploads/"))];
      await db.prepare("UPDATE tours SET image = ?, updated_at = ? WHERE id = ?")
        .bind(JSON.stringify(images), new Date().toISOString(), tour.id).run();
    }
    await audit(db, auth.user.id, "TOUR_IMAGE_UPLOADED", body.tourId || tourId, { key });
    return jsonResponse({ success: true, url: imagePath });
  }

  // Schedules
  if (subPath === "/admin/schedules" && method === "GET") {
    const rows = (await db.prepare("SELECT * FROM schedules ORDER BY departure_at ASC").all()).results || [];
    return jsonResponse(rows.map(publicSchedule));
  }
  if (subPath === "/admin/schedules" && method === "POST") {
    const { tour_id, departure_at, total_seats = 20 } = await parseBody(request);
    if (!tour_id || !departure_at) return jsonResponse({ detail: "Thiếu thông tin lịch trình." }, 422);
    const id = crypto.randomUUID();
    await db.prepare("INSERT INTO schedules (id, tour_id, departure_at, total_seats, reserved_seats, active) VALUES (?, ?, ?, ?, 0, 1)")
      .bind(id, tour_id, new Date(departure_at).toISOString(), Number(total_seats)).run();
    const s = await db.prepare("SELECT * FROM schedules WHERE id = ?").bind(id).first();
    return jsonResponse(publicSchedule(s), 201);
  }
  const schedMatch = subPath.match(/^\/admin\/schedules\/([^/]+)$/);
  if (schedMatch) {
    const sid = decodeURIComponent(schedMatch[1]);
    if (method === "PATCH") {
      const body = await parseBody(request);
      if (body.departure_at !== undefined) await db.prepare("UPDATE schedules SET departure_at = ? WHERE id = ?").bind(new Date(body.departure_at).toISOString(), sid).run();
      if (body.total_seats !== undefined) await db.prepare("UPDATE schedules SET total_seats = ? WHERE id = ?").bind(Number(body.total_seats), sid).run();
      if (body.active !== undefined) await db.prepare("UPDATE schedules SET active = ? WHERE id = ?").bind(body.active ? 1 : 0, sid).run();
      const updated = await db.prepare("SELECT * FROM schedules WHERE id = ?").bind(sid).first();
      return jsonResponse(publicSchedule(updated));
    }
    if (method === "DELETE") {
      await db.prepare("UPDATE schedules SET active = 0 WHERE id = ?").bind(sid).run();
      return jsonResponse({ status: "ok", id: sid });
    }
  }

  // Bookings & Refunds
  if (subPath === "/admin/bookings" && method === "GET") {
    const rows = (await db.prepare(`
      SELECT b.*, s.departure_at AS schedule_departure_at
      FROM bookings b LEFT JOIN schedules s ON s.id = b.schedule_id
      ORDER BY b.created_at DESC LIMIT 100
    `).all()).results || [];
    return jsonResponse(await Promise.all(rows.map(async b => ({
      ...(await bookingDict(db, b)),
      customerPhone: b.customer_phone,
      customerEmail: b.customer_email,
      customerNotes: b.note || "",
      departureDate: b.schedule_departure_at ? iso(b.schedule_departure_at) : null,
      cancellationReason: b.cancellation_reason || "",
      userId: b.user_id
    }))));
  }

  const adminConfirmMatch = subPath.match(/^\/admin\/bookings\/([^/]+)\/confirm-payment$/);
  if (adminConfirmMatch && method === "POST") {
    const param = decodeURIComponent(adminConfirmMatch[1]);
    const body = await parseBody(request);
    const b = await db.prepare("SELECT * FROM bookings WHERE id = ? OR reference = ?").bind(param, param).first();
    if (!b) return jsonResponse({ detail: "Không tìm thấy đơn." }, 404);
    const ref = String(body.reference || "").trim();
    if (ref.length < 8 || ref.length > 180) {
      return jsonResponse({ detail: "Mã giao dịch đối soát phải có từ 8 đến 180 ký tự." }, 422);
    }
    if (b.status === "PAID" || b.status === "CONFIRMED") {
      return jsonResponse(await bookingDict(db, b));
    }
    if (b.status !== "PENDING_PAYMENT" || Date.parse(b.expires_at) <= Date.now()) {
      return jsonResponse({ detail: "Đơn đã hết hạn hoặc không còn chờ thanh toán." }, 409);
    }
    const now = new Date().toISOString();
    const transactionId = `ADMIN-${crypto.randomUUID()}`;
    const results = await db.batch([
      db.prepare(`
        UPDATE bookings SET status = 'PAID', payment_evidence = ?, payment_confirmed_at = ?, updated_at = ?
        WHERE id = ? AND status = 'PENDING_PAYMENT' AND expires_at > ?
      `).bind(ref, now, now, b.id, now),
      db.prepare(`
        INSERT INTO payment_transactions (transaction_id, booking_id, transfer_type, amount, gateway, content, created_at)
        SELECT ?, ?, 'in', ?, 'admin', ?, ?
        WHERE EXISTS (SELECT 1 FROM bookings WHERE id = ? AND status = 'PAID' AND payment_evidence = ?)
      `).bind(transactionId, b.id, b.total_price, ref, now, b.id, ref)
    ]);
    if (Number(results[0]?.meta?.changes || 0) !== 1) {
      return jsonResponse({ detail: "Đơn đã được cập nhật bởi yêu cầu khác." }, 409);
    }
    const updated = await db.prepare("SELECT * FROM bookings WHERE id = ?").bind(b.id).first();
    await audit(db, auth.user.id, "PAYMENT_MANUALLY_VERIFIED", b.id, { reference: ref });
    return jsonResponse(await bookingDict(db, updated));
  }

  const refundQrMatch = subPath.match(/^\/admin\/bookings\/([^/]+)\/refund-qr$/);
  if (refundQrMatch && method === "GET") {
    const param = decodeURIComponent(refundQrMatch[1]);
    const booking = await db.prepare("SELECT * FROM bookings WHERE id = ? OR reference = ?").bind(param, param).first();
    if (!booking) return jsonResponse({ detail: "Không tìm thấy đơn." }, 404);
    if (booking.status !== "REFUND_PENDING") {
      return jsonResponse({ detail: "Đơn không có yêu cầu hoàn tiền đang chờ xử lý." }, 409);
    }
    const bankBin = String(booking.refund_bank_bin || "").trim();
    const accountNumber = String(booking.refund_account_number || "").trim();
    const accountName = String(booking.refund_account_name || "").trim();
    if (!/^\d{6}$/.test(bankBin) || !/^[A-Za-z0-9]{4,19}$/.test(accountNumber) ||
        !accountName || accountName.length > 70 || !/^RF[A-F0-9]{16}$/.test(booking.refund_reference || "")) {
      return jsonResponse({ detail: "Yêu cầu hoàn tiền thiếu BIN ngân hàng, số tài khoản hoặc tên chủ tài khoản hợp lệ." }, 409);
    }
    const transferContent = `REFUND ${booking.refund_reference}`;
    const params = new URLSearchParams({
      amount: String(booking.total_price),
      addInfo: transferContent,
      accountName
    });
    const qrDataUrl = `https://img.vietqr.io/image/${bankBin}-${accountNumber}-compact2.png?${params}`;
    return jsonResponse({
      qrDataUrl,
      amount: Number(booking.total_price),
      transferContent,
      refundReference: booking.refund_reference,
      bankName: booking.refund_bank_name,
      accountNumber,
      accountName
    });
  }

  const adminBookingMatch = subPath.match(/^\/admin\/bookings\/([^/]+)$/);
  if (adminBookingMatch && method === "PATCH") {
    const param = decodeURIComponent(adminBookingMatch[1]);
    const body = await parseBody(request);
    const booking = await db.prepare("SELECT * FROM bookings WHERE id = ? OR reference = ?").bind(param, param).first();
    if (!booking) return jsonResponse({ detail: "Không tìm thấy đơn." }, 404);
    if (booking.status === "REFUND_PENDING" || booking.status === "REFUNDED") {
      return jsonResponse({ detail: "Đơn đang chờ hoàn hoặc đã hoàn tiền; không thể đổi trạng thái tại đây." }, 409);
    }
    const allowedTransitions = {
      PAID: ["CONFIRMED"],
      CONFIRMED: ["COMPLETED"],
      PENDING_PAYMENT: ["CANCELLED"]
    };
    if (!allowedTransitions[booking.status]?.includes(body.status)) {
      return jsonResponse({ detail: "Chuyển trạng thái đơn không hợp lệ." }, 409);
    }
    const now = new Date().toISOString();
    const result = await db.prepare(`
      UPDATE bookings SET status = ?, cancellation_reason = ?, updated_at = ?
      WHERE id = ? AND status = ? AND seats_released = 0
    `).bind(
      body.status,
      body.status === "CANCELLED" ? String(body.reason || "Admin hủy đơn").slice(0, 300) : booking.cancellation_reason,
      now, booking.id, booking.status
    ).run();
    if (Number(result?.meta?.changes || 0) !== 1) {
      return jsonResponse({ detail: "Đơn đã được cập nhật bởi yêu cầu khác." }, 409);
    }
    if (body.status === "CANCELLED") {
      const cancelled = await db.prepare("SELECT * FROM bookings WHERE id = ?").bind(booking.id).first();
      await releaseBookingInventory(db, cancelled);
    }
    const updated = await db.prepare("SELECT * FROM bookings WHERE id = ?").bind(booking.id).first();
    await audit(db, auth.user.id, "BOOKING_STATUS_UPDATED", booking.id, { status: body.status });
    return jsonResponse(await bookingDict(db, updated));
  }

  const adminRefundMatch = subPath.match(/^\/admin\/bookings\/([^/]+)\/approve-refund$/);
  if (adminRefundMatch && method === "POST") {
    return jsonResponse({ detail: "Chỉ webhook SePay đã xác thực giao dịch tiền ra mới có thể xác nhận hoàn tiền." }, 409);
  }

  // Vouchers Admin
  if (subPath === "/admin/vouchers" && method === "GET") {
    const rows = (await db.prepare("SELECT * FROM vouchers ORDER BY created_at DESC").all()).results || [];
    return jsonResponse(await Promise.all(rows.map(async v => publicVoucher(v, await buildAdminVoucherStats(db, v.id)))));
  }
  if (subPath === "/admin/vouchers" && method === "POST") {
    const d = await parseBody(request);
    const code = String(d.code || "").trim().toUpperCase();
    const id = "VCH-" + crypto.randomUUID().slice(0, 8).toUpperCase();
    const now = new Date().toISOString();
    await db.prepare(`
      INSERT INTO vouchers (id, code, name, description, discount_type, discount_value, max_discount, min_order_value, scope_type, scope_regions_json, scope_tour_ids_json, start_at, end_at, usage_limit, used_count, per_user_limit, target_audience, active, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?)
    `).bind(
      id, code, d.name || code, d.description || "", d.discount_type || d.discountType || "percent",
      Number(d.discount_value || d.discountValue || 10), d.max_discount ?? d.maxDiscount ?? null,
      Number(d.min_order_value || d.minOrderValue || 0), d.scope_type || d.scopeType || "all",
      JSON.stringify(safeJsonStringArray(d.scope_regions || d.scopeRegions)),
      JSON.stringify(safeJsonStringArray(d.scope_tour_ids || d.scopeTourIds)),
      d.start_at || d.startAt || now, d.end_at || d.endAt || now,
      Number(d.usage_limit ?? d.usageLimit ?? 100), Number(d.per_user_limit ?? d.perUserLimit ?? 1),
      d.target_audience || d.targetAudience || "all", d.active === false ? 0 : 1, now, now
    ).run();
    const created = await db.prepare("SELECT * FROM vouchers WHERE id = ?").bind(id).first();
    return jsonResponse(publicVoucher(created, await buildAdminVoucherStats(db, id)), 201);
  }
  const vchMatch = subPath.match(/^\/admin\/vouchers\/([^/]+)$/);
  if (vchMatch) {
    const vid = decodeURIComponent(vchMatch[1]);
    if (method === "DELETE") {
      await db.prepare("DELETE FROM vouchers WHERE id = ? OR UPPER(code) = UPPER(?)").bind(vid, vid).run();
      return jsonResponse({ status: "ok", id: vid });
    }
    if (method === "PATCH") {
      const b = await parseBody(request);
      if (b.active !== undefined) await db.prepare("UPDATE vouchers SET active = ?, updated_at = ? WHERE id = ?").bind(b.active ? 1 : 0, new Date().toISOString(), vid).run();
      const updated = await db.prepare("SELECT * FROM vouchers WHERE id = ?").bind(vid).first();
      return jsonResponse(publicVoucher(updated, await buildAdminVoucherStats(db, vid)));
    }
  }

  if (subPath === "/admin/articles" && method === "POST") {
    const body = await parseBody(request);
    const title = typeof body.title === "string" ? body.title.trim() : "";
    const slug = typeof body.slug === "string" ? body.slug.trim().toLowerCase() : "";
    const summary = String(body.summary || "").trim();
    const content = String(body.content || "").trim();
    const image = String(body.image || "").trim();
    if (title.length < 3 || title.length > 180 || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug) ||
        summary.length > 2000 || content.length > 30000 || image.length > 1000) {
      return jsonResponse({ detail: "Thông tin bài viết không hợp lệ." }, 422);
    }
    const now = new Date().toISOString();
    const result = await db.prepare(`
      INSERT INTO articles (title, slug, summary, content, image, active, created_at)
      VALUES (?, ?, ?, ?, ?, 1, ?)
    `).bind(title, slug, summary, content, image, now).run();
    const article = await db.prepare("SELECT * FROM articles WHERE id = ?")
      .bind(result.meta.last_row_id).first();
    await audit(db, auth.user.id, "ARTICLE_CREATED", article.id);
    return jsonResponse(article, 201);
  }

  const articleMatch = subPath.match(/^\/admin\/articles\/(\d+)$/);
  if (articleMatch) {
    const articleId = Number(articleMatch[1]);
    const article = await db.prepare("SELECT * FROM articles WHERE id = ?").bind(articleId).first();
    if (!article) return jsonResponse({ detail: "Không tìm thấy bài viết." }, 404);
    if (method === "PATCH") {
      const body = await parseBody(request);
      const allowed = new Set(["title", "slug", "summary", "content", "image", "active"]);
      const unsupported = Object.keys(body).find(key => !allowed.has(key));
      if (unsupported) return jsonResponse({ detail: `Không hỗ trợ cập nhật trường "${unsupported}".` }, 422);
      const entries = Object.entries(body);
      if (!entries.length) return jsonResponse({ detail: "Không có trường nào cần cập nhật." }, 422);
      const updates = new Map(entries);
      if (updates.has("title") && (typeof updates.get("title") !== "string" ||
          updates.get("title").trim().length < 3 || updates.get("title").length > 180)) {
        return jsonResponse({ detail: "Tiêu đề bài viết không hợp lệ." }, 422);
      }
      if (updates.has("slug") && (typeof updates.get("slug") !== "string" ||
          !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(updates.get("slug")))) {
        return jsonResponse({ detail: "Slug bài viết không hợp lệ." }, 422);
      }
      for (const [field, maxLength] of [["summary", 2000], ["content", 30000], ["image", 1000]]) {
        if (updates.has(field) && (typeof updates.get(field) !== "string" || updates.get(field).length > maxLength)) {
          return jsonResponse({ detail: `Trường "${field}" không hợp lệ.` }, 422);
        }
      }
      if (updates.has("active")) updates.set("active", updates.get("active") ? 1 : 0);
      const columns = [...updates.keys()].map(field => `${field} = ?`);
      await db.prepare(`UPDATE articles SET ${columns.join(", ")} WHERE id = ?`)
        .bind(...updates.values(), articleId).run();
      const updated = await db.prepare("SELECT * FROM articles WHERE id = ?").bind(articleId).first();
      await audit(db, auth.user.id, "ARTICLE_UPDATED", articleId);
      return jsonResponse(updated);
    }
    if (method === "DELETE") {
      await db.prepare("UPDATE articles SET active = 0 WHERE id = ?").bind(articleId).run();
      await audit(db, auth.user.id, "ARTICLE_ARCHIVED", articleId);
      return jsonResponse({ status: "ok", id: articleId });
    }
  }

  return null;
}
