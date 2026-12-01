const path = require("path");
const fs = require("fs");
const crypto = require("node:crypto");
const { FRONTEND_DIR } = require("../config/env");
const { db } = require("../database/sqlite");
const { iso } = require("./crypto");

function deleteOldTourUploads(tourId, exceptRelativePath = null) {
  if (!tourId) return;
  try {
    const uploadDir = path.join(FRONTEND_DIR, "assets", "images", "uploads");
    if (!fs.existsSync(uploadDir)) return;
    const safeId = String(tourId).replace(/[^a-zA-Z0-9_-]/g, "_");
    const exceptFile = exceptRelativePath ? path.basename(exceptRelativePath) : null;

    const files = fs.readdirSync(uploadDir);
    for (const file of files) {
      if (exceptFile && file === exceptFile) continue;
      if (file.startsWith(safeId + "_") || file.startsWith(safeId + ".") || file.startsWith("tour-" + safeId)) {
        try {
          fs.unlinkSync(path.join(uploadDir, file));
          console.log(`[CLEANUP] Đã xóa ảnh cũ "${file}" của tour ${tourId} để tiết kiệm tài nguyên.`);
        } catch (e) {
          console.warn(`[CLEANUP] Lỗi xóa file ${file}:`, e.message);
        }
      }
    }
  } catch (err) {
    console.warn("[CLEANUP] Lỗi dọn dẹp ảnh cũ:", err.message);
  }
}

function saveBase64Image(dataUri, tourId) {
  if (!dataUri || typeof dataUri !== "string" || !dataUri.startsWith("data:image/")) {
    return dataUri;
  }
  try {
    const match = dataUri.match(/^data:image\/([a-zA-Z0-9+]+);base64,(.+)$/);
    if (!match) return dataUri;
    const rawExt = match[1].toLowerCase();
    const ext = rawExt === "jpeg" || rawExt === "jpg" ? "jpg" : rawExt === "png" ? "png" : rawExt === "webp" ? "webp" : "jpg";
    const buffer = Buffer.from(match[2], "base64");

    const uploadDir = path.join(FRONTEND_DIR, "assets", "images", "uploads");
    if (!fs.existsSync(uploadDir)) {
      fs.mkdirSync(uploadDir, { recursive: true });
    }
    const safeId = String(tourId || "tour").replace(/[^a-zA-Z0-9_-]/g, "_");
    const fileName = `${safeId}_${Date.now()}.${ext}`;
    fs.writeFileSync(path.join(uploadDir, fileName), buffer);
    const savedPath = `assets/images/uploads/${fileName}`;

    deleteOldTourUploads(safeId, savedPath);
    return savedPath;
  } catch (err) {
    console.warn("[UPLOAD] Lỗi lưu ảnh base64:", err.message);
    return dataUri;
  }
}

function tourImages(imageValue) {
  if (!imageValue) return [];
  if (!imageValue.startsWith("[")) return [imageValue];

  const images = JSON.parse(imageValue);
  if (!Array.isArray(images) || !images.every(image => typeof image === "string")) {
    throw new TypeError("Dữ liệu ảnh tour không hợp lệ.");
  }
  return images.filter(Boolean);
}

function publicSchedule(s) {
  const total = Number(s.total_seats);
  const reserved = Number(s.reserved_seats || 0);
  return {
    id: s.id,
    tourId: s.tour_id,
    departureAt: iso(s.departure_at),
    totalSeats: total,
    availableSeats: Math.max(0, total - reserved),
    active: Boolean(s.active)
  };
}

function tourDepartureStatus(tourId) {
  try {
    const allSchedules = db.prepare(`
      SELECT id, departure_at, total_seats, reserved_seats, active
      FROM schedules
      WHERE tour_id = ? AND active = 1
      ORDER BY departure_at ASC
    `).all(tourId);

    if (allSchedules.length === 0) {
      return { isExpired: false, isSoldOut: false, availableSeats: 20, nextDeparture: null, hasSchedules: false };
    }

    const todayStr = new Date().toISOString().slice(0, 10);
    const futureSchedules = allSchedules.filter(s => String(s.departure_at || "") >= todayStr);

    if (futureSchedules.length === 0) {
      return { isExpired: true, isSoldOut: false, availableSeats: 0, nextDeparture: null, hasSchedules: true };
    }

    const nextSched = futureSchedules[0];
    const avail = Math.max(0, Number(nextSched.total_seats) - Number(nextSched.reserved_seats || 0));
    return {
      isExpired: false,
      isSoldOut: avail <= 0,
      availableSeats: avail,
      nextDeparture: nextSched.departure_at,
      hasSchedules: true
    };
  } catch (_) {
    return { isExpired: false, isSoldOut: false, availableSeats: 20, nextDeparture: null, hasSchedules: false };
  }
}

function tourAvailableSeats(tourId) {
  return tourDepartureStatus(tourId).availableSeats;
}

function tourSchedules(tourId) {
  try {
    const rows = db.prepare(`
      SELECT * FROM schedules
      WHERE tour_id = ? AND active = 1 AND departure_at >= date('now')
      ORDER BY departure_at ASC
    `).all(tourId);
    return rows.map(publicSchedule);
  } catch (_) {
    return [];
  }
}

function safeJsonStringArray(raw) {
  if (!raw) return [];
  if (Array.isArray(raw)) return raw.map(item => String(item || "").trim()).filter(Boolean);
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (!trimmed) return [];
    if (trimmed.startsWith("[")) {
      try {
        const parsed = JSON.parse(trimmed);
        if (Array.isArray(parsed)) return parsed.map(item => String(item || "").trim()).filter(Boolean);
      } catch (_) { }
    }
    return trimmed.split(/\r?\n/).map(s => s.trim()).filter(Boolean);
  }
  return [];
}

function buildDayItineraryFromItems(tourId) {
  try {
    const items = db.prepare(`
      SELECT day_number, sequence, category, title, description, location, start_time
      FROM itinerary_items WHERE tour_id = ? ORDER BY day_number, sequence
    `).all(tourId);
    if (!items.length) return [];
    const days = new Map();
    for (const item of items) {
      const dayNum = Number(item.day_number);
      const cleanTitle = String(item.title || "")
        .replace(/\s*-\s*Buổi\s+(sáng|chiều|tối)\s*$/i, "")
        .trim();
      if (!days.has(dayNum)) {
        days.set(dayNum, {
          day: dayNum,
          title: cleanTitle || `Lịch trình ngày ${dayNum}`,
          morning: "",
          afternoon: "",
          evening: "",
          morningCategory: "transport",
          afternoonCategory: "activity",
          eveningCategory: "meal"
        });
      }
      const dayObj = days.get(dayNum);
      if (cleanTitle && dayObj.title.startsWith("Lịch trình ngày ")) {
        dayObj.title = cleanTitle;
      }
      const slot = ["morning", "afternoon", "evening"][Number(item.sequence) - 1];
      const text = item.description || item.title || "";
      if (slot) {
        dayObj[slot] = text;
        dayObj[`${slot}Category`] = item.category || dayObj[`${slot}Category`];
      } else {
        dayObj.evening = [dayObj.evening, text].filter(Boolean).join("\n");
      }
    }
    return Array.from(days.values());
  } catch (_) {
    return [];
  }
}

function publicTour(t) {
  const images = tourImages(t.image);
  let itinerary = [];
  if (t.itinerary_json) {
    try {
      itinerary = JSON.parse(t.itinerary_json);
    } catch (_) {
      itinerary = [];
    }
  }
  const structuredItinerary = buildDayItineraryFromItems(t.id);
  if (structuredItinerary.length > 0) {
    itinerary = structuredItinerary;
  }
  const description = t.description || "";
  const highlights = description.split(/\r?\n/).map(s => s.trim()).filter(Boolean);
  const depStatus = tourDepartureStatus(t.id);
  return {
    id: t.id,
    slug: t.slug,
    title: t.title,
    region: t.region,
    duration: t.duration,
    departure: t.departure,
    transport: t.transport,
    image: images[0] || "",
    images,
    itinerary,
    description,
    highlights,
    badge: t.badge || (depStatus.isExpired ? "ĐÃ HẾT HẠN" : (depStatus.isSoldOut ? "HẾT CHỖ" : "")),
    inclusions: safeJsonStringArray(t.inclusions_json),
    exclusions: safeJsonStringArray(t.exclusions_json),
    terms: safeJsonStringArray(t.terms_json),
    price: Number(t.price),
    originalPrice: Number(t.original_price),
    isFlashSale: Boolean(t.flash_sale),
    active: Boolean(t.active),
    isExpired: depStatus.isExpired,
    isSoldOut: depStatus.isSoldOut,
    departureStatus: depStatus.isExpired ? "EXPIRED" : (depStatus.isSoldOut ? "SOLD_OUT" : "AVAILABLE"),
    availableSeats: depStatus.availableSeats,
    schedules: tourSchedules(t.id),
    updatedAt: iso(t.updated_at)
  };
}

function adminTourDetails(tour) {
  const costItems = db.prepare(`
    SELECT id, category, name, notes, amount_per_person
    FROM tour_cost_items WHERE tour_id = ? ORDER BY category, name
  `).all(tour.id).map(item => ({
    id: item.id,
    category: item.category,
    name: item.name,
    notes: item.notes,
    amountPerPerson: Number(item.amount_per_person)
  }));
  const itinerary = db.prepare(`
    SELECT day_number, sequence, category, title, description, location, start_time
    FROM itinerary_items WHERE tour_id = ? ORDER BY day_number, sequence
  `).all(tour.id).map(item => ({
    dayNumber: Number(item.day_number),
    sequence: Number(item.sequence),
    category: item.category,
    title: item.title,
    description: item.description,
    location: item.location,
    startTime: item.start_time
  }));
  const baseCost = costItems.reduce((sum, item) => sum + item.amountPerPerson, 0);

  return {
    tour: { ...publicTour(tour), active: Boolean(tour.active) },
    baseCost,
    grossMarginPerPerson: Number(tour.price) - baseCost,
    costItems,
    itinerary
  };
}

function userDict(u) {
  let totalBookings = 0;
  try {
    const row = db.prepare("SELECT COUNT(*) AS c FROM bookings WHERE user_id = ?").get(u.id);
    if (row && typeof row.c === "number") totalBookings = row.c;
  } catch (_) { }

  return {
    id: u.id,
    fullName: u.full_name,
    email: u.email,
    phone: u.phone,
    role: u.role,
    avatar: u.avatar || null,
    createdAt: u.created_at || null,
    totalBookings,
    active: Boolean(u.active)
  };
}

function bookingDict(b) {
  let tourId = b.tour_id || null;
  if (!tourId && b.schedule_id) {
    try {
      const sched = db.prepare("SELECT tour_id FROM schedules WHERE id = ?").get(b.schedule_id);
      if (sched) tourId = sched.tour_id;
    } catch (_) { }
  }
  const totalPrice = Number(b.total_price) || 0;
  const discountAmount = Number(b.discount_amount || 0);
  const subtotalPrice = Number(b.subtotal_price) > 0 ? Number(b.subtotal_price) : Math.round(totalPrice / 1.1 + discountAmount);
  const subtotalAfterDiscount = Math.max(0, subtotalPrice - discountAmount);
  let vatAmount = Math.max(0, totalPrice - subtotalAfterDiscount);
  let finalTotalPrice = totalPrice;
  if (vatAmount === 0 && subtotalAfterDiscount > 0) {
    vatAmount = Math.round(subtotalAfterDiscount * 0.10);
    finalTotalPrice = subtotalAfterDiscount + vatAmount;
  }

  return {
    id: b.id,
    reference: b.reference,
    scheduleId: b.schedule_id,
    tourId,
    tourTitle: b.tour_title,
    customerName: b.customer_name,
    customerPhone: b.customer_phone || "",
    customerEmail: b.customer_email || "",
    pickupLocation: b.pickup_location || "",
    adults: Number(b.adults),
    children: Number(b.children),
    infants: Number(b.infants),
    seats: Number(b.seats_held),
    unitPrice: Number(b.unit_price),
    subtotalPrice,
    subtotal: subtotalAfterDiscount,
    discountAmount,
    voucherCode: b.voucher_code || null,
    voucherName: b.voucher_name || null,
    vatRate: 10,
    vatAmount,
    totalPrice: finalTotalPrice,
    pricing: {
      subtotal: subtotalPrice,
      discount: discountAmount,
      vatAmount,
      total: finalTotalPrice
    },
    status: b.status,
    paid: ["PAID", "CONFIRMED", "COMPLETED"].includes(b.status),
    paymentEvidence: b.payment_evidence || null,
    paymentConfirmedAt: b.payment_confirmed_at ? iso(b.payment_confirmed_at) : null,
    cancellationReason: b.cancellation_reason || null,
    expiresAt: iso(b.expires_at),
    createdAt: iso(b.created_at),
    updatedAt: iso(b.updated_at)
  };
}

function formatVndServer(amount) {
  return Number(amount || 0).toLocaleString("vi-VN") + " đ";
}

function parseEndTimestamp(raw) {
  const str = String(raw || "").trim();
  if (!str) return NaN;
  if (/^\d{4}-\d{2}-\d{2}$/.test(str)) {
    return Date.parse(str + "T23:59:59.999Z");
  }
  return Date.parse(str);
}

function audit(actorId, eventType, subjectId, details = {}) {
  try {
    const aId = actorId !== undefined && actorId !== null ? String(actorId) : "SYSTEM";
    const sId = subjectId !== undefined && subjectId !== null && String(subjectId).trim() ? String(subjectId) : aId;
    db.prepare(`
      INSERT INTO audit_events (id, actor_id, event_type, subject_id, details, created_at)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run(crypto.randomUUID(), aId, eventType, sId, JSON.stringify(details), new Date().toISOString());
  } catch (err) {
    console.error("Audit error:", err);
  }
}

function calculateTotals(unitPrice, adults, children = 0, infants = 0) {
  const childPrice = Math.floor((unitPrice * 75 + 50) / 100);
  const infantPrice = Math.floor((unitPrice * 10 + 50) / 100);
  return (unitPrice * adults) + (childPrice * children) + (infantPrice * infants);
}

function calculatePricingBreakdown(unitPrice, adults, children = 0, infants = 0, discount = 0) {
  const subtotal = calculateTotals(unitPrice, adults, children, infants);
  const validDiscount = Math.min(subtotal, Math.max(0, Math.round(Number(discount) || 0)));
  const afterDiscount = Math.max(0, subtotal - validDiscount);
  const vatAmount = Math.round(afterDiscount * 0.10);
  const total = afterDiscount + vatAmount;
  return { subtotal, discount: validDiscount, afterDiscount, vatAmount, total };
}

module.exports = {
  deleteOldTourUploads,
  saveBase64Image,
  tourImages,
  publicSchedule,
  tourDepartureStatus,
  tourAvailableSeats,
  tourSchedules,
  safeJsonStringArray,
  buildDayItineraryFromItems,
  publicTour,
  adminTourDetails,
  userDict,
  bookingDict,
  formatVndServer,
  parseEndTimestamp,
  audit,
  calculateTotals,
  calculatePricingBreakdown
};
