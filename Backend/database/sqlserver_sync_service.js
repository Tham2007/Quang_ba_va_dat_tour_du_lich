/**
 * SQL Server Persistence Service for Delta Travel (12-Table Schema)
 * Provides explicit SQL Transactions, COMMIT/ROLLBACK, and AUDITLOG tracking
 * Directly interacts with Microsoft SQL Server on SmarterASP.NET
 */
const mssql = require('mssql');
const crypto = require("node:crypto");
const { SQL_SERVER_CONFIG } = require("../config/env");

let pool = null;
let connectPromise = null;
const RESOLUTION_CACHE_LIMIT = 512;
const dynamicTourMap = new Map();
const dynamicSchedMap = new Map();

function cacheResolution(cache, key, value) {
  if (cache.has(key)) cache.delete(key);
  if (cache.size >= RESOLUTION_CACHE_LIMIT) {
    cache.delete(cache.keys().next().value);
  }
  cache.set(key, value);
}

function setPool(p) {
  pool = p;
  lastPingTime = p ? Date.now() : 0;
}

function legacyItineraryActivities(text, category = "activity") {
  const content = String(text || "").replace(/^\s*BUỔI\s+(?:SÁNG|CHIỀU|TỐI)\s*$/gim, "").trim();
  return content.split(/\r?\n/).map(line => line.trim()).filter(Boolean).map(line => {
    const time = line.match(/^(\d{1,2}[:h]\d{2}(?:\s*[–—-]\s*\d{1,2}[:h]\d{2})?)\s*[:：-]?\s*(.*)$/i);
    return {
      title: "",
      description: time ? time[2].trim() : line,
      start_time: time ? time[1].trim() : null,
      location: "",
      category: ["morning", "afternoon", "evening"].includes(String(category).toLowerCase()) ? "activity" : (category || "activity")
    };
  });
}

function normalizeItineraryDays(rawItinerary) {
  if (!Array.isArray(rawItinerary) || rawItinerary.length === 0) return [];
  const daysMap = new Map();
  for (let i = 0; i < rawItinerary.length; i++) {
    const item = rawItinerary[i];
    const dayNum = Number(item.day_number || item.day || (i + 1));
    if (!daysMap.has(dayNum)) {
      daysMap.set(dayNum, {
        day: dayNum,
        day_number: dayNum,
        title: "",
        schedule: "",
        activities: [],
        morning: "",
        afternoon: "",
        evening: "",
        meals: item.meals || item.buaAn || 'Sáng, Trưa, Tối'
      });
    }
    const d = daysMap.get(dayNum);
    const rawTitle = String(item.title || "").trim();
    const legacyPeriod = rawTitle.match(/\s*-\s*Buổi\s+(sáng|chiều|tối)\s*$/i);
    const cleanTitle = String(item.day_title || item.dayTitle || rawTitle.replace(/\s*-\s*Buổi\s+(sáng|chiều|tối)\s*$/i, "")).trim();
    if (cleanTitle && (!d.title || d.title.startsWith(`Ngày ${dayNum}`))) {
      d.title = cleanTitle;
    }
    if (item.schedule) {
      d.schedule = String(item.schedule).trim();
    } else if (Array.isArray(item.activities)) {
      d.activities.push(...item.activities.map(activity => typeof activity === "string" ? {
        title: "",
        description: activity,
        start_time: null,
        location: "",
        category: "activity"
      } : ({
        title: String(activity.title || "").trim(),
        description: String(activity.description || "").trim(),
        start_time: activity.start_time || activity.startTime || null,
        location: activity.location || "",
        category: activity.category || "activity"
      })).filter(activity => activity.title || activity.description || activity.start_time));
    } else if (item.morning || item.afternoon || item.evening) {
      for (const period of ["morning", "afternoon", "evening"]) {
        d.activities.push(...legacyItineraryActivities(item[period], item[`${period}Category`] || "activity"));
      }
    } else if (item.description || rawTitle) {
      const category = String(item.category || "activity").toLowerCase();
      if (item.is_day_summary || legacyPeriod || ["morning", "afternoon", "evening"].includes(category) ||
          /^\s*BUỔI\s+(SÁNG|CHIỀU|TỐI)\s*$/im.test(String(item.description || ""))) {
        d.activities.push(...legacyItineraryActivities(item.description, item.category));
      } else if (item.description || rawTitle !== cleanTitle) {
        d.activities.push({
          title: item.day_title || item.dayTitle ? rawTitle : (rawTitle === cleanTitle ? "" : rawTitle),
          description: String(item.description || "").trim(),
          start_time: item.start_time || item.startTime || null,
          location: item.location || "",
          category: item.category || "activity"
        });
      }
    }
    if (item.meals || item.buaAn) d.meals = item.meals || item.buaAn;
  }
  return Array.from(daysMap.values()).sort((a, b) => a.day - b.day);
}

function itineraryRowValues(day) {
  const title = (day.title || `Khám phá ngày ${day.day}`).slice(0, 200);
  let parts = [];
  if (day.schedule) {
    parts.push(day.schedule);
  } else if (Array.isArray(day.activities) && day.activities.length > 0) {
    parts = day.activities.map(activity => {
      const heading = [activity.start_time, activity.title].filter(Boolean).join(" - ");
      return [heading, activity.description].filter(Boolean).join(": ");
    }).filter(Boolean);
  } else {
    if (day.morning) parts.push(`BUỔI SÁNG\n${day.morning}`);
    if (day.afternoon) parts.push(`BUỔI CHIỀU\n${day.afternoon}`);
    if (day.evening) parts.push(`BUỔI TỐI\n${day.evening}`);
  }
  if (day.description && parts.length === 0) parts.push(day.description);
  return {
    title,
    description: parts.length > 0 ? parts.join("\n") : "Chương trình chi tiết sẽ được cập nhật.",
    meals: (day.meals || "Sáng, Trưa, Tối").slice(0, 100)
  };
}

async function insertItineraryRows(tx, maTour, days) {
  const batchSize = 300;
  for (let offset = 0; offset < days.length; offset += batchSize) {
    const batch = days.slice(offset, offset + batchSize);
    const req = new mssql.Request(tx);
    req.input("maTour", mssql.Int, maTour);
    const values = batch.map((day, index) => {
      const suffix = String(index);
      const row = itineraryRowValues(day);
      req.input(`day${suffix}`, mssql.Int, day.day);
      req.input(`title${suffix}`, mssql.NVarChar(200), row.title);
      req.input(`description${suffix}`, mssql.NVarChar(mssql.MAX), row.description);
      req.input(`meals${suffix}`, mssql.NVarChar(100), row.meals);
      return `(@maTour, @day${suffix}, @title${suffix}, @description${suffix}, @meals${suffix})`;
    });
    await req.query(`
      INSERT INTO dbo.LICH_TRINH_DETAIL (MaTour, NgayThu, TieuDeNgay, NoiDungChiTiet, BuaAn)
      VALUES ${values.join(",")}
    `);
  }
}

async function replaceTourImages(tx, maTour, images) {
  const cleanImages = images.slice(0, 12).filter(image =>
    typeof image === "string" && image.length > 0 && image.length <= 500 && !image.startsWith("data:image/")
  );
  const deleteRequest = new mssql.Request(tx);
  deleteRequest.input("tourId", mssql.Int, maTour);
  await deleteRequest.query("DELETE FROM dbo.HINHANH_TOUR WHERE MaTour = @tourId");
  if (!cleanImages.length) return;

  const request = new mssql.Request(tx);
  request.input("tourId", mssql.Int, maTour);
  const values = cleanImages.map((image, index) => {
    const suffix = String(index);
    request.input(`url${suffix}`, mssql.NVarChar(500), image);
    request.input(`sort${suffix}`, mssql.Int, index);
    return `(@tourId, @url${suffix}, N'Hình ảnh tour Delta Travel', @sort${suffix}, CASE WHEN @sort${suffix} = 0 THEN 1 ELSE 0 END)`;
  });
  await request.query(`
    INSERT INTO dbo.HINHANH_TOUR (MaTour, DuongDanAnh, GhiChu, ThuTu, LaAnhDaiDien)
    VALUES ${values.join(",")}
  `);
}

let lastConnectionError = null;
let lastPingTime = 0;

function getLastError() {
  return lastConnectionError;
}

async function closePool() {
  if (connectPromise) await connectPromise;
  const currentPool = pool;
  pool = null;
  lastPingTime = 0;
  if (currentPool) await currentPool.close();
}

async function getPool(forceReconnect = false) {
  if (!SQL_SERVER_CONFIG.user || !SQL_SERVER_CONFIG.server || !SQL_SERVER_CONFIG.database) {
    lastConnectionError = "Thiếu cấu hình máy chủ SQL Server (server/user/database)";
    return null;
  }
  if (connectPromise) return connectPromise;

  if (pool && (pool.connected !== false && typeof pool.request === 'function')) {
    if (forceReconnect || Date.now() - lastPingTime > 15000) {
      const currentPool = pool;
      try {
        await currentPool.request().query('SELECT 1');
        lastPingTime = Date.now();
        lastConnectionError = null;
        return currentPool;
      } catch (error) {
        lastConnectionError = error.message;
        if (pool === currentPool) pool = null;
        try {
          await currentPool.close();
        } catch (closeError) {
          console.warn('[SQL SERVER SERVICE] Failed to close stale pool:', closeError.message);
        }
      }
    } else {
      return pool;
    }
  }

  if (pool && (pool.connected === false || typeof pool.request !== 'function')) {
    const stalePool = pool;
    pool = null;
    try {
      await stalePool.close();
    } catch (closeError) {
      console.warn('[SQL SERVER SERVICE] Failed to close disconnected pool:', closeError.message);
    }
  }

  if (connectPromise) return connectPromise;
  if (!SQL_SERVER_CONFIG.password) {
    lastConnectionError = "Chưa cấu hình mật khẩu SQL Server (SQL_SERVER_PASS hoặc DELTA_MSSQL_PASSWORD)";
    console.warn('[SQL SERVER SERVICE] Warning: Missing SQL Server password. Ensure SQL_SERVER_PASS or DELTA_MSSQL_PASSWORD is set in Render Environment Variables.');
    return null;
  }

  connectPromise = (async () => {
    try {
      const newPool = new mssql.ConnectionPool(SQL_SERVER_CONFIG);
      await newPool.connect();
      newPool.on('error', err => {
        console.warn('[SQL SERVER SERVICE] Connection pool background error:', err.message);
        if (pool === newPool) {
          pool = null;
          lastPingTime = 0;
          lastConnectionError = err.message;
          newPool.close().catch(closeError => {
            console.warn('[SQL SERVER SERVICE] Failed to close errored pool:', closeError.message);
          });
        }
      });
      pool = newPool;
      lastPingTime = Date.now();
      lastConnectionError = null;
      console.log('[SQL SERVER SERVICE] Connected to', SQL_SERVER_CONFIG.server, SQL_SERVER_CONFIG.database);
      return pool;
    } catch (err) {
      lastConnectionError = err.message;
      console.warn('[SQL SERVER SERVICE] Connection error:', err.message);
      pool = null;
      return null;
    } finally {
      connectPromise = null;
    }
  })();

  return await connectPromise;
}

/**
 * Map between external Tour ID (e.g. "DL-HL01" or "1") and SQL Server MaTour (INT)
 */
async function resolveMaTour(poolRef, tourId) {
  if (!tourId) return null;
  const strId = String(tourId).trim().toUpperCase();
  if (dynamicTourMap.has(strId)) return dynamicTourMap.get(strId);

  const num = Number(tourId);
  if (Number.isInteger(num) && num > 0) {
    const check = await poolRef.request()
      .input('mt', mssql.Int, num)
      .query('SELECT MaTour FROM dbo.TOUR WHERE MaTour = @mt');
    if (check.recordset.length > 0) {
      cacheResolution(dynamicTourMap, strId, num);
      return num;
    }
  }

  // Resolve catalog IDs stored in the legacy SQL Server schema.
  const mapping = {
    'DL-HL01': 1,
    'DL-DN02': 2,
    'DL-PQ03': 3,
    'DL-SP04': 4,
    'DL-SP05': 4,
    'DL-DL04': 7,
    'DL-MT06': 9,
    'DL-NB07': 10,
    'DL-HG08': 11,
    'DL-CB09': 12,
    'DL-MC10': 13,
    'DL-HU11': 14,
    'DL-NT12': 15,
    'DL-QN13': 16,
    'DL-PY14': 17,
    'DL-TN15': 18,
    'DL-CD16': 19
  };

  if (mapping[strId]) {
    const check = await poolRef.request()
      .input('mt', mssql.Int, mapping[strId])
      .query('SELECT MaTour FROM dbo.TOUR WHERE MaTour = @mt');
    if (check.recordset.length > 0) {
      cacheResolution(dynamicTourMap, strId, mapping[strId]);
      return mapping[strId];
    }
  }

  // Newer deployments may persist custom identifiers in TOUR columns.
  try {
    const codeLookup = await poolRef.request()
      .input('code', mssql.VarChar(40), strId)
      .input('slug', mssql.VarChar(180), String(tourId).trim())
      .query('SELECT TOP (1) MaTour FROM dbo.TOUR WHERE UPPER(TourCode) = @code OR Slug = @slug ORDER BY MaTour');
    if (codeLookup.recordset.length > 0) {
      const maTour = codeLookup.recordset[0].MaTour;
      cacheResolution(dynamicTourMap, strId, maTour);
      return maTour;
    }
  } catch (error) {
    if (error.number !== 207) throw error;
  }

  // Look up from dbo.AUDITLOG for dynamic/custom tours
  try {
    const auditCheck = await poolRef.request()
      .input('pat1', mssql.NVarChar, `%"tourId":"${tourId}"%`)
      .input('pat2', mssql.NVarChar, `%"tourId":"${strId}"%`)
      .input('pat3', mssql.NVarChar, `%"id":"${tourId}"%`)
      .query(`
        SELECT TOP 1 DuLieuMoi FROM dbo.AUDITLOG 
        WHERE (DuLieuMoi LIKE @pat1 OR DuLieuMoi LIKE @pat2 OR DuLieuMoi LIKE @pat3)
        ORDER BY MaLog DESC
      `);
    if (auditCheck.recordset.length > 0) {
      const parsed = JSON.parse(auditCheck.recordset[0].DuLieuMoi);
      if (parsed && (parsed.maTour || parsed.newMaTour)) {
        const found = Number(parsed.maTour || parsed.newMaTour);
        cacheResolution(dynamicTourMap, strId, found);
        return found;
      }
    }
  } catch (_) { }

  // Fallback: search by title snippet only when a meaningful suffix exists (never match '%%')
  const stripped = String(tourId).replace(/^DL-[A-Z0-9]+-?/i, '').trim().slice(0, 15);
  if (stripped.length >= 2) {
    const searchStr = '%' + stripped + '%';
    const q = await poolRef.request()
      .input('s', mssql.NVarChar, searchStr)
      .query('SELECT TOP 1 MaTour FROM dbo.TOUR WHERE TenTour LIKE @s ORDER BY MaTour ASC');
    if (q.recordset.length > 0) {
      cacheResolution(dynamicTourMap, strId, q.recordset[0].MaTour);
      return q.recordset[0].MaTour;
    }
  }

  return null;
}

/**
 * Resolve MaChuyen from schedule ID (e.g. "1", "SCHED-1", or UUID)
 */
async function resolveMaChuyen(poolRef, scheduleId, tourId = null) {
  if (!scheduleId) return null;
  const strId = String(scheduleId).trim();
  if (dynamicSchedMap.has(strId)) return dynamicSchedMap.get(strId);

  const cleanId = strId.replace(/^SCHED-/i, '');
  const num = Number(cleanId);
  if (Number.isInteger(num) && num > 0) {
    const check = await poolRef.request()
      .input('mc', mssql.Int, num)
      .query('SELECT MaChuyen FROM dbo.CHUYENKHOIHANH WHERE MaChuyen = @mc');
    if (check.recordset.length > 0) {
      cacheResolution(dynamicSchedMap, strId, num);
      return num;
    }
  }

  // Look up from dbo.AUDITLOG for UUID scheduleId
  try {
    const aCheck = await poolRef.request()
      .input('sid', mssql.NVarChar, `%"${scheduleId}"%`)
      .query(`
        SELECT TOP 1 DuLieuMoi FROM dbo.AUDITLOG
        WHERE HanhDong IN ('ADMIN_CREATE_SCHEDULE', 'SCHEDULE_CREATED', 'BOOKING_SQLSERVER_CREATED')
          AND DuLieuMoi LIKE @sid
        ORDER BY MaLog DESC
      `);
    if (aCheck.recordset.length > 0) {
      const d = JSON.parse(aCheck.recordset[0].DuLieuMoi);
      if (d && d.maChuyen) {
        const mcNum = Number(d.maChuyen);
        cacheResolution(dynamicSchedMap, strId, mcNum);
        return mcNum;
      }
    }
  } catch (_) { }

  if (tourId) {
    const maTour = await resolveMaTour(poolRef, tourId);
    if (maTour) {
      const sCheck = await poolRef.request()
        .input('mt', mssql.Int, maTour)
        .query(`
          SELECT TOP 1 MaChuyen
          FROM dbo.CHUYENKHOIHANH
          WHERE MaTour = @mt
          ORDER BY
            CASE WHEN TrangThaiChuyen = N'Mở bán' AND SoChoToiDa > SoChoDaDat THEN 0 ELSE 1 END ASC,
            MaChuyen DESC
        `);
      if (sCheck.recordset.length > 0) {
        const found = sCheck.recordset[0].MaChuyen;
        cacheResolution(dynamicSchedMap, strId, found);
        return found;
      }
    }
  }

  return null;
}

/**
 * 1. UPDATE TOUR (Transaction with COMMIT & ROLLBACK)
 */
async function updateTour(tourId, patchData, userId = null) {
  let p = await getPool();
  if (!p) throw new Error("Chưa kết nối được với Microsoft SQL Server.");
  let maTour = await resolveMaTour(p, tourId);
  if (!maTour) {
    throw new Error(`Không tìm thấy tour ${tourId} trong SQL Server (dbo.TOUR).`);
  }

  let tx;
  try {
    tx = new mssql.Transaction(p);
    await tx.begin();
  } catch (txErr) {
    console.warn("[SQL SERVER] Transaction begin failed, reconnecting pool:", txErr.message);
    p = await getPool(true);
    if (!p) throw txErr;
    tx = new mssql.Transaction(p);
    await tx.begin();
  }
  try {
    // 1. Lấy dữ liệu cũ để ghi Audit
    const oldRes = await new mssql.Request(tx)
      .input('mt', mssql.Int, maTour)
      .query(`
        SELECT MaTour, TenTour, GiaKhuyenNghi, Duration, Departure, Transport, LichTrinhTongQuan
        FROM dbo.TOUR WHERE MaTour = @mt
      `);
    const oldData = oldRes.recordset[0] || {};

    // 2. Chuẩn bị trường cập nhật
    const updates = [];
    const req = new mssql.Request(tx);
    req.input('maTour', mssql.Int, maTour);

    if (patchData.title !== undefined) {
      req.input('ten', mssql.NVarChar(200), String(patchData.title).slice(0, 200));
      updates.push('TenTour = @ten');
    }
    if (patchData.description !== undefined) {
      req.input('moTa', mssql.NVarChar(mssql.MAX), String(patchData.description));
      updates.push('MoTaChiTiet = @moTa');
    }
    if (patchData.price !== undefined) {
      req.input('gia', mssql.Decimal(18, 2), Number(patchData.price));
      updates.push('GiaKhuyenNghi = @gia');
    }
    if (patchData.original_price !== undefined || patchData.originalPrice !== undefined) {
      req.input('originalPrice', mssql.Decimal(18, 2), Number(patchData.original_price ?? patchData.originalPrice));
      updates.push('OriginalPrice = @originalPrice');
    }
    if (patchData.active !== undefined) {
      req.input('tt', mssql.Bit, patchData.active ? 1 : 0);
      updates.push('TrangThai = @tt');
    }
    const simpleFields = [
      ['slug', 'Slug', mssql.VarChar(180), 180],
      ['region', 'Region', mssql.NVarChar(30), 30],
      ['badge', 'Badge', mssql.NVarChar(80), 80]
    ];
    for (const [key, column, type, maxLength] of simpleFields) {
      if (patchData[key] !== undefined) {
        req.input(key, type, String(patchData[key] || '').slice(0, maxLength));
        updates.push(`${column} = @${key}`);
      }
    }
    if (patchData.flash_sale !== undefined || patchData.isFlashSale !== undefined) {
      req.input('flashSale', mssql.Bit, patchData.flash_sale || patchData.isFlashSale ? 1 : 0);
      updates.push('FlashSale = @flashSale');
    }
    for (const [key, column] of [['inclusions', 'InclusionsJson'], ['exclusions', 'ExclusionsJson'], ['terms', 'TermsJson']]) {
      if (patchData[key] !== undefined) {
        req.input(key, mssql.NVarChar(mssql.MAX), JSON.stringify(Array.isArray(patchData[key]) ? patchData[key] : []));
        updates.push(`${column} = @${key}`);
      }
    }
    const imageList = Array.isArray(patchData.images) && patchData.images.length > 0
      ? patchData.images
      : (patchData.image ? [patchData.image] : []);
    if (imageList.length > 0) {
      req.input('anh', mssql.NVarChar(500), String(imageList[0]).slice(0, 500));
      updates.push('HinhAnhDaiDien = @anh');
    }
    if (patchData.duration !== undefined) {
      req.input('duration', mssql.NVarChar(30), String(patchData.duration).slice(0, 30));
      updates.push('Duration = @duration');
    }
    if (patchData.departure !== undefined) {
      req.input('departure', mssql.NVarChar(255), String(patchData.departure).slice(0, 255));
      updates.push('Departure = @departure');
    }
    if (patchData.transport !== undefined) {
      req.input('transport', mssql.NVarChar(255), String(patchData.transport).slice(0, 255));
      updates.push('Transport = @transport');
    }
    if (patchData.duration || patchData.departure || patchData.transport) {
      const summary = `${patchData.duration || oldData.Duration || oldData.LichTrinhTongQuan?.split('|')[0]?.trim() || '3N2Đ'} | ${patchData.departure || oldData.Departure || 'Hà Nội'} | ${patchData.transport || oldData.Transport || 'Xe VIP'}`;
      req.input('lichTrinh', mssql.NVarChar(500), summary.slice(0, 500));
      updates.push('LichTrinhTongQuan = @lichTrinh');
    }

    if (updates.length > 0) {
      await req.query(`UPDATE dbo.TOUR SET ${updates.join(', ')} WHERE MaTour = @maTour`);
    }

    // 2.1. Cập nhật chi tiết lịch trình vào dbo.LICH_TRINH_DETAIL nếu có trong patchData
    const rawItin = patchData.itinerary || patchData.itinerary_json;
    let normalizedItin = [];
    if (rawItin) {
      const parsedItin = (typeof rawItin === 'string') ? JSON.parse(rawItin) : rawItin;
      normalizedItin = normalizeItineraryDays(parsedItin);
      const delReq = new mssql.Request(tx);
      delReq.input('mt', mssql.Int, maTour);
      await delReq.query('DELETE FROM dbo.LICH_TRINH_DETAIL WHERE MaTour = @mt');
      if (normalizedItin.length > 0) {
        await insertItineraryRows(tx, maTour, normalizedItin);
      }
    }

    // 3. Cập nhật số chỗ nếu có
    const incomingSeats = patchData.available_seats ?? patchData.availableSeats;
    if (incomingSeats !== undefined && incomingSeats !== null) {
      const seatsNum = Number(incomingSeats);
      if (!isNaN(seatsNum) && seatsNum >= 0) {
        const sReq = new mssql.Request(tx);
        sReq.input('mt', mssql.Int, maTour);
        sReq.input('sc', mssql.Int, seatsNum);
        const updRes = await sReq.query(`
          UPDATE dbo.CHUYENKHOIHANH
          SET SoChoToiDa = SoChoDaDat + @sc
          WHERE MaTour = @mt AND TrangThaiChuyen = N'Mở bán'
        `);
        if (!updRes.rowsAffected || updRes.rowsAffected[0] === 0) {
          const insSchedReq = new mssql.Request(tx);
          const depDate = new Date(Date.now() + 7 * 86400000);
          const retDate = new Date(Date.now() + 10 * 86400000);
          insSchedReq.input('mt', mssql.Int, maTour);
          insSchedReq.input('dep', mssql.DateTime, depDate);
          insSchedReq.input('ret', mssql.DateTime, retDate);
          insSchedReq.input('gia', mssql.Decimal(18, 2), patchData.price ? Number(patchData.price) : (oldData.GiaKhuyenNghi || 2000000));
          insSchedReq.input('seats', mssql.Int, Math.max(1, seatsNum));
          await insSchedReq.query(`
            INSERT INTO dbo.CHUYENKHOIHANH (MaTour, NgayKhoiHanh, NgayKetThuc, GiaThucTe, SoChoToiDa, SoChoDaDat, TrangThaiChuyen)
            VALUES (@mt, @dep, @ret, @gia, @seats, 0, N'Mở bán')
          `);
        }
      }
    }

    if (imageList.length > 0) await replaceTourImages(tx, maTour, imageList);

    // 4. Ghi Audit Log vào dbo.AUDITLOG
    const aReq = new mssql.Request(tx);
    aReq.input('uid', mssql.Int, userId ? Number(userId) || null : null);
    aReq.input('hd', mssql.NVarChar(100), 'ADMIN_UPDATE_TOUR');
    aReq.input('cu', mssql.NVarChar(mssql.MAX), JSON.stringify({ maTour, giaCu: oldData.GiaKhuyenNghi, tenCu: oldData.TenTour }));
    aReq.input('moi', mssql.NVarChar(mssql.MAX), JSON.stringify({
      maTour,
      tourId,
      ...patchData,
      itinerary: normalizedItin.length > 0 ? normalizedItin : (patchData.itinerary || [])
    }));
    await aReq.query(`
      INSERT INTO dbo.AUDITLOG (MaNguoiThucHien, HanhDong, DuLieuCu, DuLieuMoi, ThoiGian)
      VALUES (@uid, @hd, @cu, @moi, GETDATE())
    `);

    const res = await new mssql.Request(tx)
      .input('mt', mssql.Int, maTour)
      .query(`
        SELECT MaTour, MaDanhMuc, TourCode, Slug, TenTour, Region, Duration, Departure, Transport,
               LichTrinhTongQuan, MoTaChiTiet, ItineraryJson, GiaKhuyenNghi, OriginalPrice,
               HinhAnhDaiDien, FlashSale, Badge, InclusionsJson, ExclusionsJson, TermsJson,
               TrangThai, UpdatedAt
        FROM dbo.TOUR WHERE MaTour = @mt
      `);
    await tx.commit();
    console.log(`[SQL SERVER] COMMITTED UPDATE dbo.TOUR (MaTour: ${maTour})`);
    return { success: true, maTour, tour: res.recordset[0] };
  } catch (err) {
    await tx.rollback();
    console.error(`[SQL SERVER] ROLLBACK UPDATE dbo.TOUR (MaTour: ${maTour}):`, err.message);
    throw err;
  }
}

/**
 * 2. REPLACE TOUR DETAILS (Giá bán & Lịch trình chi tiết từng ngày)
 */
async function replaceTourDetails(tourId, details, userId = null) {
  let p = await getPool();
  if (!p) throw new Error("Chưa kết nối được với Microsoft SQL Server.");
  let maTour = await resolveMaTour(p, tourId);
  if (!maTour) {
    throw new Error(`Không tìm thấy tour ${tourId} trong SQL Server (dbo.TOUR).`);
  }

  let tx;
  try {
    tx = new mssql.Transaction(p);
    await tx.begin();
  } catch (txErr) {
    console.warn("[SQL SERVER] Transaction begin failed in replaceTourDetails, reconnecting pool:", txErr.message);
    p = await getPool(true);
    if (!p) throw txErr;
    tx = new mssql.Transaction(p);
    await tx.begin();
  }
  try {
    // 1. Cập nhật giá bán trong dbo.TOUR
    const price = Number(details.price);
    if (price && price > 0) {
      const pReq = new mssql.Request(tx);
      pReq.input('mt', mssql.Int, maTour);
      pReq.input('gia', mssql.Decimal(18, 2), price);
      await pReq.query('UPDATE dbo.TOUR SET GiaKhuyenNghi = @gia WHERE MaTour = @mt');
    }

    // 2. Cập nhật chi tiết lịch trình trong dbo.LICH_TRINH_DETAIL
    const normalizedItin = normalizeItineraryDays(details.itinerary);
    const delReq = new mssql.Request(tx);
    delReq.input('mt', mssql.Int, maTour);
    await delReq.query('DELETE FROM dbo.LICH_TRINH_DETAIL WHERE MaTour = @mt');
    if (normalizedItin.length > 0) {
      await insertItineraryRows(tx, maTour, normalizedItin);
    }

    // 3. Ghi vết AUDITLOG bảo toàn đầy đủ chi phí gốc nội bộ & lịch trình
    const effectiveOrigPrice = Number(details.original_price ?? details.originalPrice ?? 0);
    const aReq = new mssql.Request(tx);
    aReq.input('uid', mssql.Int, userId ? Number(userId) || null : null);
    aReq.input('hd', mssql.NVarChar(100), 'ADMIN_REPLACE_TOUR_DETAILS');
    aReq.input('moi', mssql.NVarChar(mssql.MAX), JSON.stringify({
      maTour,
      tourId,
      price,
      original_price: effectiveOrigPrice,
      originalPrice: effectiveOrigPrice,
      cost_items: details.cost_items || details.costItems || [],
      itinerary: normalizedItin.length > 0 ? normalizedItin : (details.itinerary || []),
      structured_itinerary: details.itinerary || [],
      daysCount: normalizedItin.length || details.itinerary?.length || 0
    }));
    await aReq.query(`
      INSERT INTO dbo.AUDITLOG (MaNguoiThucHien, HanhDong, DuLieuCu, DuLieuMoi, ThoiGian)
      VALUES (@uid, @hd, NULL, @moi, GETDATE())
    `);

    await tx.commit();
    console.log(`[SQL SERVER] COMMITTED REPLACE DETAILS (MaTour: ${maTour}, Price: ${price}, Itinerary: ${normalizedItin.length} days)`);
    return { success: true, maTour };
  } catch (err) {
    await tx.rollback();
    console.error(`[SQL SERVER] ROLLBACK REPLACE DETAILS (MaTour: ${maTour}):`, err.message);
    throw err;
  }
}

/**
 * 3. CREATE TOUR (Chèn mới vào dbo.TOUR + Lịch khởi hành + Lịch trình)
 */
async function createTour(tourData, userId = null) {
  const p = await getPool();
  if (!p) throw new Error("SQL Server is unavailable.");
  const tx = new mssql.Transaction(p);
  await tx.begin();
  try {
    const catId = Number(tourData.categoryId || tourData.MaDanhMuc || 1);
    const tenTour = String(tourData.title || tourData.TenTour || 'Tour Mới').slice(0, 200);
    const moTa = String(tourData.description || tourData.MoTaChiTiet || '');
    const lichTrinh = `${tourData.duration || '3N2Đ'} | ${tourData.departure || 'Hà Nội'} | ${tourData.transport || 'Xe VIP'}`.slice(0, 500);
    const gia = Number(tourData.price) || 2000000;
    const anh = String(tourData.image || (Array.isArray(tourData.images) ? tourData.images[0] : 'assets/images/halong.png')).slice(0, 255);
    const active = tourData.active !== undefined ? (tourData.active ? 1 : 0) : 1;
    const tourCode = String(tourData.id || "").trim().toUpperCase() || null;
    const slug = String(tourData.slug || (tourCode ? tourCode.toLowerCase() : `tour-${Date.now()}`)).slice(0, 180);
    const region = String(tourData.region || "north").slice(0, 30);
    const originalPrice = Number(tourData.original_price ?? tourData.originalPrice ?? gia) || gia;
    const inclusions = JSON.stringify(Array.isArray(tourData.inclusions) ? tourData.inclusions : []);
    const exclusions = JSON.stringify(Array.isArray(tourData.exclusions) ? tourData.exclusions : []);
    const terms = JSON.stringify(Array.isArray(tourData.terms) ? tourData.terms : []);
    const itineraryJson = typeof tourData.itinerary_json === "string"
      ? tourData.itinerary_json
      : JSON.stringify(Array.isArray(tourData.itinerary) ? tourData.itinerary : []);

    const tReq = new mssql.Request(tx);
    tReq.input('catId', mssql.Int, catId);
    tReq.input('ten', mssql.NVarChar(200), tenTour);
    tReq.input('mota', mssql.NVarChar(mssql.MAX), moTa);
    tReq.input('lt', mssql.NVarChar(500), lichTrinh);
    tReq.input('gia', mssql.Decimal(18, 2), gia);
    tReq.input('anh', mssql.VarChar(255), anh);
    tReq.input('tt', mssql.Bit, active);
    tReq.input('tourCode', mssql.VarChar(40), tourCode);
    tReq.input('slug', mssql.VarChar(180), slug);
    tReq.input('region', mssql.NVarChar(30), region);
    tReq.input('duration', mssql.NVarChar(30), String(tourData.duration || "3N2Đ").slice(0, 30));
    tReq.input('departure', mssql.NVarChar(255), String(tourData.departure || "Hà Nội / TP.HCM").slice(0, 255));
    tReq.input('transport', mssql.NVarChar(255), String(tourData.transport || "Xe du lịch").slice(0, 255));
    tReq.input('originalPrice', mssql.Decimal(18, 2), originalPrice);
    tReq.input('flashSale', mssql.Bit, tourData.flash_sale || tourData.isFlashSale ? 1 : 0);
    tReq.input('badge', mssql.NVarChar(80), String(tourData.badge || "").slice(0, 80));
    tReq.input('inclusions', mssql.NVarChar(mssql.MAX), inclusions);
    tReq.input('exclusions', mssql.NVarChar(mssql.MAX), exclusions);
    tReq.input('terms', mssql.NVarChar(mssql.MAX), terms);
    tReq.input('itineraryJson', mssql.NVarChar(mssql.MAX), itineraryJson);

    const insRes = await tReq.query(`
      INSERT INTO dbo.TOUR (
        MaDanhMuc, TenTour, MoTaChiTiet, LichTrinhTongQuan, GiaKhuyenNghi, HinhAnhDaiDien, TrangThai,
        TourCode, Slug, Region, Duration, Departure, Transport, OriginalPrice, FlashSale, Badge,
        InclusionsJson, ExclusionsJson, TermsJson, ItineraryJson
      )
      OUTPUT INSERTED.MaTour
      VALUES (
        @catId, @ten, @mota, @lt, @gia, @anh, @tt,
        @tourCode, @slug, @region, @duration, @departure, @transport, @originalPrice, @flashSale, @badge,
        @inclusions, @exclusions, @terms, @itineraryJson
      )
    `);
    const newMaTour = insRes.recordset[0].MaTour;

    // Chèn lịch khởi hành mẫu 7 ngày tới
    const sReq = new mssql.Request(tx);
    const depDate = new Date();
    depDate.setDate(depDate.getDate() + 7);
    const retDate = new Date(depDate);
    retDate.setDate(retDate.getDate() + 3);
    const seats = Number(tourData.available_seats ?? tourData.availableSeats ?? 25);

    sReq.input('mt', mssql.Int, newMaTour);
    sReq.input('dep', mssql.DateTime, depDate);
    sReq.input('ret', mssql.DateTime, retDate);
    sReq.input('gia', mssql.Decimal(18, 2), gia);
    sReq.input('soCho', mssql.Int, seats);
    const sRes = await sReq.query(`
      INSERT INTO dbo.CHUYENKHOIHANH (MaTour, NgayKhoiHanh, NgayKetThuc, GiaThucTe, SoChoToiDa, SoChoDaDat, TrangThaiChuyen)
      OUTPUT INSERTED.MaChuyen
      VALUES (@mt, @dep, @ret, @gia, @soCho, 0, N'Mở bán')
    `);
    const newMaChuyen = sRes.recordset?.[0]?.MaChuyen;
    if (newMaChuyen) {
      cacheResolution(dynamicSchedMap, String(newMaChuyen), newMaChuyen);
      cacheResolution(dynamicSchedMap, 'SCHED-' + newMaChuyen, newMaChuyen);
    }

    // Chèn chi tiết lịch trình vào dbo.LICH_TRINH_DETAIL nếu có
    const rawItin = tourData.itinerary || tourData.itinerary_json;
    let normalizedItin = [];
    if (rawItin) {
      const parsedItin = (typeof rawItin === 'string') ? JSON.parse(rawItin) : rawItin;
      normalizedItin = normalizeItineraryDays(parsedItin);
      await insertItineraryRows(tx, newMaTour, normalizedItin);
    }

    if (tourData.images || tourData.image) {
      await replaceTourImages(tx, newMaTour, tourData.images || [tourData.image]);
    }

    // Ghi Audit Log
    const aReq = new mssql.Request(tx);
    aReq.input('uid', mssql.Int, userId ? Number(userId) || null : null);
    aReq.input('hd', mssql.NVarChar(100), 'ADMIN_CREATE_TOUR');
    aReq.input('moi', mssql.NVarChar(mssql.MAX), JSON.stringify({
      maTour: newMaTour,
      tourId: tourData.id,
      maChuyen: newMaChuyen,
      tenTour,
      gia,
      itinerary: normalizedItin
    }));
    await aReq.query(`
      INSERT INTO dbo.AUDITLOG (MaNguoiThucHien, HanhDong, DuLieuCu, DuLieuMoi, ThoiGian)
      VALUES (@uid, @hd, NULL, @moi, GETDATE())
    `);

    await tx.commit();
    if (tourData.id) {
      cacheResolution(dynamicTourMap, String(tourData.id).toUpperCase(), newMaTour);
    }
    console.log(`[SQL SERVER] COMMITTED CREATE dbo.TOUR (MaTour: ${newMaTour}, MaChuyen: ${newMaChuyen})`);
    return { success: true, maTour: newMaTour, maChuyen: newMaChuyen };
  } catch (err) {
    await tx.rollback();
    console.error('[SQL SERVER] ROLLBACK CREATE TOUR:', err.message);
    throw err;
  }
}

/**
 * 4. DELETE / DEACTIVATE TOUR
 */
async function deleteTour(tourId, userId = null) {
  const p = await getPool();
  if (!p) throw new Error("Chưa kết nối được với Microsoft SQL Server.");
  const maTour = await resolveMaTour(p, tourId);
  if (!maTour) {
    throw new Error(`Không tìm thấy tour ${tourId} trong Microsoft SQL Server (dbo.TOUR).`);
  }

  const tx = new mssql.Transaction(p);
  await tx.begin();
  try {
    const tReq = new mssql.Request(tx);
    tReq.input('mt', mssql.Int, maTour);
    await tReq.query('UPDATE dbo.TOUR SET TrangThai = 0 WHERE MaTour = @mt');

    const aReq = new mssql.Request(tx);
    aReq.input('uid', mssql.Int, userId ? Number(userId) || null : null);
    aReq.input('hd', mssql.NVarChar(100), 'ADMIN_DEACTIVATE_TOUR');
    aReq.input('moi', mssql.NVarChar(mssql.MAX), JSON.stringify({ maTour, tourId }));
    await aReq.query(`
      INSERT INTO dbo.AUDITLOG (MaNguoiThucHien, HanhDong, DuLieuCu, DuLieuMoi, ThoiGian)
      VALUES (@uid, @hd, NULL, @moi, GETDATE())
    `);

    await tx.commit();
    console.log(`[SQL SERVER] COMMITTED DEACTIVATE dbo.TOUR (MaTour: ${maTour})`);
    return { success: true, maTour };
  } catch (err) {
    await tx.rollback();
    throw err;
  }
}

/**
 * 5. CREATE SCHEDULE (Chèn vào dbo.CHUYENKHOIHANH)
 */
async function createSchedule(payload, userId = null) {
  const p = await getPool();
  if (!p) throw new Error("Chưa kết nối được với Microsoft SQL Server.");
  const maTour = await resolveMaTour(p, payload.tour_id || payload.tourId);
  if (!maTour) {
    throw new Error(`Không tìm thấy tour ${payload.tour_id || payload.tourId} trong Microsoft SQL Server để tạo lịch.`);
  }

  const tx = new mssql.Transaction(p);
  await tx.begin();
  try {
    const depDate = new Date(payload.departure_at || payload.departureAt);
    const retDate = new Date(depDate);
    retDate.setDate(retDate.getDate() + 3);
    const totalSeats = Number(payload.total_seats || payload.totalSeats) || 20;

    // Lấy giá tour hiện tại
    const tourQ = await new mssql.Request(tx)
      .input('mt', mssql.Int, maTour)
      .query('SELECT GiaKhuyenNghi FROM dbo.TOUR WHERE MaTour = @mt');
    const giaThucTe = tourQ.recordset[0]?.GiaKhuyenNghi || 2000000;

    const sReq = new mssql.Request(tx);
    sReq.input('mt', mssql.Int, maTour);
    sReq.input('dep', mssql.DateTime, depDate);
    sReq.input('ret', mssql.DateTime, retDate);
    sReq.input('gia', mssql.Decimal(18, 2), giaThucTe);
    sReq.input('seats', mssql.Int, totalSeats);
    sReq.input('tt', mssql.NVarChar(50), 'Mở bán');

    const insRes = await sReq.query(`
      INSERT INTO dbo.CHUYENKHOIHANH (MaTour, NgayKhoiHanh, NgayKetThuc, GiaThucTe, SoChoToiDa, SoChoDaDat, TrangThaiChuyen)
      OUTPUT INSERTED.MaChuyen
      VALUES (@mt, @dep, @ret, @gia, @seats, 0, @tt)
    `);
    const newMaChuyen = insRes.recordset[0].MaChuyen;

    const aReq = new mssql.Request(tx);
    aReq.input('uid', mssql.Int, userId ? Number(userId) || null : null);
    aReq.input('hd', mssql.NVarChar(100), 'ADMIN_CREATE_SCHEDULE');
    aReq.input('moi', mssql.NVarChar(mssql.MAX), JSON.stringify({ maChuyen: newMaChuyen, maTour, depDate, totalSeats }));
    await aReq.query(`
      INSERT INTO dbo.AUDITLOG (MaNguoiThucHien, HanhDong, DuLieuCu, DuLieuMoi, ThoiGian)
      VALUES (@uid, @hd, NULL, @moi, GETDATE())
    `);

    await tx.commit();
    console.log(`[SQL SERVER] COMMITTED CREATE dbo.CHUYENKHOIHANH (MaChuyen: ${newMaChuyen})`);
    return { success: true, maChuyen: newMaChuyen };
  } catch (err) {
    await tx.rollback();
    console.error('[SQL SERVER] ROLLBACK CREATE SCHEDULE:', err.message);
    throw err;
  }
}

/**
 * 6. UPDATE SCHEDULE (Cập nhật ngày, số chỗ, trạng thái trong dbo.CHUYENKHOIHANH)
 */
async function updateSchedule(scheduleId, patchData, userId = null) {
  const p = await getPool();
  if (!p) throw new Error("Chưa kết nối được với Microsoft SQL Server.");
  const maChuyen = await resolveMaChuyen(p, scheduleId, patchData.tour_id || patchData.tourId);
  if (!maChuyen) {
    throw new Error(`Lịch khởi hành ${scheduleId} không tồn tại trong SQL Server.`);
  }

  const tx = new mssql.Transaction(p);
  await tx.begin();
  try {
    const updates = [];
    const req = new mssql.Request(tx);
    req.input('mc', mssql.Int, maChuyen);

    const departureAt = patchData.departure_at ?? patchData.departureAt;
    if (departureAt) {
      const depDate = new Date(departureAt);
      const retDate = new Date(depDate);
      retDate.setDate(retDate.getDate() + 3);
      req.input('dep', mssql.DateTime, depDate);
      req.input('ret', mssql.DateTime, retDate);
      updates.push('NgayKhoiHanh = @dep', 'NgayKetThuc = @ret');
    }

    const totalSeats = patchData.total_seats ?? patchData.totalSeats;
    const availSeats = patchData.available_seats ?? patchData.availableSeats;
    if (totalSeats !== undefined && !isNaN(Number(totalSeats))) {
      const seatsNum = Number(totalSeats);
      req.input('seats', mssql.Int, seatsNum);
      updates.push('SoChoToiDa = @seats');
      if (availSeats !== undefined && !isNaN(Number(availSeats))) {
        const reservedSeats = Math.max(0, seatsNum - Number(availSeats));
        req.input('reserved', mssql.Int, reservedSeats);
        updates.push('SoChoDaDat = @reserved');
      }
    } else if (availSeats !== undefined && !isNaN(Number(availSeats))) {
      const curReq = new mssql.Request(tx);
      curReq.input('mc', mssql.Int, maChuyen);
      const curRes = await curReq.query('SELECT SoChoToiDa FROM dbo.CHUYENKHOIHANH WHERE MaChuyen = @mc');
      const curTotal = curRes.recordset[0]?.SoChoToiDa || 25;
      const reservedSeats = Math.max(0, curTotal - Number(availSeats));
      req.input('reserved', mssql.Int, reservedSeats);
      updates.push('SoChoDaDat = @reserved');
    }

    if (patchData.active !== undefined) {
      req.input('tt', mssql.NVarChar(50), patchData.active ? 'Mở bán' : 'Tạm dừng');
      updates.push('TrangThaiChuyen = @tt');
    } else if (patchData.status !== undefined) {
      const statusMap = { 'OPEN': 'Mở bán', 'CLOSED': 'Tạm dừng', 'CANCELLED': 'Hủy chuyến', 'COMPLETED': 'Hoàn thành' };
      const ttStr = statusMap[String(patchData.status).toUpperCase()] || (patchData.status === 'Đã đóng' ? 'Tạm dừng' : patchData.status);
      req.input('tt', mssql.NVarChar(50), ttStr);
      updates.push('TrangThaiChuyen = @tt');
    }

    if (updates.length > 0) {
      await req.query(`UPDATE dbo.CHUYENKHOIHANH SET ${updates.join(', ')} WHERE MaChuyen = @mc`);
    }

    const aReq = new mssql.Request(tx);
    aReq.input('uid', mssql.Int, userId ? Number(userId) || null : null);
    aReq.input('hd', mssql.NVarChar(100), 'ADMIN_UPDATE_SCHEDULE');
    aReq.input('moi', mssql.NVarChar(mssql.MAX), JSON.stringify({ maChuyen, ...patchData }));
    await aReq.query(`
      INSERT INTO dbo.AUDITLOG (MaNguoiThucHien, HanhDong, DuLieuCu, DuLieuMoi, ThoiGian)
      VALUES (@uid, @hd, NULL, @moi, GETDATE())
    `);

    await tx.commit();
    console.log(`[SQL SERVER] COMMITTED UPDATE dbo.CHUYENKHOIHANH (MaChuyen: ${maChuyen})`);
    return { success: true, maChuyen };
  } catch (err) {
    await tx.rollback();
    console.error('[SQL SERVER] ROLLBACK UPDATE SCHEDULE:', err.message);
    throw err;
  }
}

/**
 * 7. DELETE SCHEDULE (Hủy chuyến trong dbo.CHUYENKHOIHANH)
 */
async function deleteSchedule(scheduleId, userId = null, tourId = null) {
  const p = await getPool();
  if (!p) throw new Error("Chưa kết nối được với Microsoft SQL Server.");
  const maChuyen = await resolveMaChuyen(p, scheduleId, tourId);
  if (!maChuyen) {
    throw new Error(`Lịch khởi hành ${scheduleId} không tồn tại trong SQL Server.`);
  }

  const tx = new mssql.Transaction(p);
  await tx.begin();
  try {
    const sReq = new mssql.Request(tx);
    sReq.input('mc', mssql.Int, maChuyen);
    await sReq.query(`UPDATE dbo.CHUYENKHOIHANH SET TrangThaiChuyen = N'Hủy chuyến' WHERE MaChuyen = @mc`);

    const aReq = new mssql.Request(tx);
    aReq.input('uid', mssql.Int, userId ? Number(userId) || null : null);
    aReq.input('hd', mssql.NVarChar(100), 'ADMIN_DELETE_SCHEDULE');
    aReq.input('moi', mssql.NVarChar(mssql.MAX), JSON.stringify({ maChuyen }));
    await aReq.query(`
      INSERT INTO dbo.AUDITLOG (MaNguoiThucHien, HanhDong, DuLieuCu, DuLieuMoi, ThoiGian)
      VALUES (@uid, @hd, NULL, @moi, GETDATE())
    `);

    await tx.commit();
    console.log(`[SQL SERVER] COMMITTED DELETE dbo.CHUYENKHOIHANH (MaChuyen: ${maChuyen})`);
    return { success: true, maChuyen };
  } catch (err) {
    await tx.rollback();
    throw err;
  }
}

function makeRequest(target) {
  if (target && typeof target.request === 'function') {
    return target.request();
  }
  return new mssql.Request(target);
}

/**
 * 8. CREATE BOOKING (Đặt tour an toàn với Transaction & Khóa Concurrency UPDLOCK, HOLDLOCK)
 * Đảm bảo ghi trực tiếp xuống dbo.DATTOUR và kích hoạt Trigger TRG_DATTOUR_CheckAndLockSeats
 */
async function createBooking({
  scheduleId,
  tourId,
  customerName,
  customerPhone,
  customerEmail,
  adults = 1,
  children = 0,
  infants = 0,
  totalSeats = null,
  totalPrice = 0,
  subtotalPrice = totalPrice,
  discountAmount = 0,
  note = "",
  bookingRef = "",
  bookingId = "",
  tourTitle = "",
  idempotencyKey = null,
  payloadFingerprint = null,
  voucherCode = null,
  voucherName = null,
  userId = null,
  expiresAt = null,
  passengers = [],
  tx: externalTx = null
}) {
  const requestedSeats = Number(adults) + Number(children) + Number(infants);
  if (!Number.isInteger(requestedSeats) || requestedSeats < 1 ||
      (totalSeats !== null && Number(totalSeats) !== requestedSeats)) {
    throw new Error("Tổng số chỗ phải bằng tổng người lớn, trẻ em và em bé.");
  }

  const p = await getPool();
  if (!p) throw new Error("SQL Server is unavailable.");

  const maChuyen = await resolveMaChuyen(p, scheduleId, tourId);
  if (!maChuyen) {
    throw new Error(`Lịch khởi hành ${scheduleId} không tồn tại trong SQL Server.`);
  }

  const isExternalTx = Boolean(externalTx);
  const tx = isExternalTx ? externalTx : new mssql.Transaction(p);
  if (!isExternalTx) {
    await tx.begin();
  }
  try {
    // 1. Khóa chuyến khởi hành với UPDLOCK, HOLDLOCK chống race condition khi nhiều khách cùng đặt chỗ
    const lockReq = makeRequest(tx);
    lockReq.input('mc', mssql.Int, maChuyen);
    const schedRes = await lockReq.query(`
      SELECT MaChuyen, MaTour, SoChoToiDa, SoChoDaDat, TrangThaiChuyen, GiaThucTe
      FROM dbo.CHUYENKHOIHANH WITH (UPDLOCK, HOLDLOCK)
      WHERE MaChuyen = @mc
    `);

    if (schedRes.recordset.length === 0) {
      throw new Error("Chuyến khởi hành không tồn tại trong hệ thống.");
    }

    const schedRow = schedRes.recordset[0];
    if (schedRow.TrangThaiChuyen !== 'Mở bán') {
      throw new Error("Chuyến khởi hành này hiện đã đóng hoặc không còn mở bán.");
    }

    const availableSeats = Number(schedRow.SoChoToiDa) - Number(schedRow.SoChoDaDat);
    if (requestedSeats > availableSeats) {
      throw new Error(`Chuyến khởi hành không đủ chỗ. Hiện chỉ còn ${Math.max(0, availableSeats)} chỗ trống. Vui lòng giảm số lượng khách hoặc chọn chuyến khác.`);
    }

    // 2. Tìm hoặc tự động khởi tạo người dùng khách hàng trong dbo.NGUOIDUNG
    const emailStr = String(customerEmail || "").trim().toLowerCase();
    const nameStr = String(customerName || "Khách Hàng").trim();
    const phoneStr = String(customerPhone || "0900000000").trim();

    const uReq = makeRequest(tx);
    uReq.input('email', mssql.VarChar(100), emailStr);
    uReq.input('name', mssql.NVarChar(100), nameStr);
    uReq.input('phone', mssql.VarChar(15), phoneStr);

    const suppliedUserId = Number(userId);
    const userRes = Number.isInteger(suppliedUserId) && suppliedUserId > 0
      ? { recordset: [{ MaNguoiDung: suppliedUserId }] }
      : await uReq.query(`
        DECLARE @uid INT;
        SELECT TOP 1 @uid = MaNguoiDung FROM dbo.NGUOIDUNG WITH (UPDLOCK, HOLDLOCK) WHERE LOWER(Email) = @email;
        IF @uid IS NULL
        BEGIN
          INSERT INTO dbo.NGUOIDUNG (HoTen, Email, SoDienThoai, MatKhau, DiaChi, VaiTro, TrangThai, NgayTao)
          VALUES (@name, @email, @phone, '$2a$12$GUEST_PASSWORD_AUTO_REGISTERED_HASH', N'Việt Nam', N'CUSTOMER', 1, GETDATE());
          SET @uid = CONVERT(INT, SCOPE_IDENTITY());
        END
        SELECT @uid AS MaNguoiDung;
      `);

    const maKhachHang = userRes.recordset[0].MaNguoiDung;

    // 3. Thêm đơn đặt tour mới vào dbo.DATTOUR
    // Trigger TRG_DATTOUR_CheckAndLockSeats trên SQL Server sẽ tự động kiểm tra số chỗ,
    // tăng SoChoDaDat, chuyển TrangThaiChuyen = 'Hết chỗ' nếu hết chỗ và ghi AUDITLOG.
    const bReq = makeRequest(tx);
    bReq.input('mkh', mssql.Int, maKhachHang);
    bReq.input('mc', mssql.Int, maChuyen);
    bReq.input('slk', mssql.Int, requestedSeats);
    bReq.input('tt', mssql.Decimal(18, 2), totalPrice);
    bReq.input('bookingId', mssql.NVarChar(36), bookingId || null);
    bReq.input('bookingRef', mssql.VarChar(30), bookingRef || null);
    bReq.input('idempotencyKey', mssql.NVarChar(100), idempotencyKey || null);
    bReq.input('fingerprint', mssql.VarChar(64), payloadFingerprint || null);
    bReq.input('tourTitle', mssql.NVarChar(255), String(tourTitle || ""));
    bReq.input('customerName', mssql.NVarChar(120), nameStr);
    bReq.input('customerPhone', mssql.VarChar(20), phoneStr);
    bReq.input('customerEmail', mssql.VarChar(254), emailStr);
    bReq.input('note', mssql.NVarChar(500), String(note || "").slice(0, 500));
    bReq.input('adults', mssql.Int, Number(adults) || 1);
    bReq.input('children', mssql.Int, Number(children) || 0);
    bReq.input('infants', mssql.Int, Number(infants) || 0);
    bReq.input('subtotal', mssql.Decimal(18, 2), Number(subtotalPrice) || 0);
    bReq.input('discount', mssql.Decimal(18, 2), Number(discountAmount) || 0);
    bReq.input('voucherCode', mssql.VarChar(50), voucherCode || null);
    bReq.input('voucherName', mssql.NVarChar(150), voucherName || null);
    bReq.input('expiresAt', mssql.DateTime2, expiresAt ? new Date(expiresAt) : new Date(Date.now() + 15 * 60 * 1000));

    const datTourRes = await bReq.query(`
      INSERT INTO dbo.DATTOUR (
        MaKhachHang, MaChuyen, NgayDat, SoLuongKhach, TongTien, TrangThaiDat,
        TrangThaiThanhToan, BookingId, Reference, IdempotencyKey, PayloadFingerprint,
        TourTitleSnapshot, CustomerName, CustomerPhone, CustomerEmail, Note,
        Adults, Children, Infants, SubtotalPrice, DiscountAmount, VoucherCode,
        VoucherName, ExpiresAt, UpdatedAt
      )
      VALUES (
        @mkh, @mc, GETDATE(), @slk, @tt, N'Chờ xác nhận',
        N'Chưa thanh toán', @bookingId, @bookingRef, @idempotencyKey, @fingerprint,
        @tourTitle, @customerName, @customerPhone, @customerEmail, @note,
        @adults, @children, @infants, @subtotal, @discount, @voucherCode,
        @voucherName, @expiresAt, SYSUTCDATETIME()
      );
      SELECT CAST(SCOPE_IDENTITY() AS INT) AS MaDatTour;
    `);

    const maDatTour = datTourRes.recordset[0].MaDatTour;

    // 4. Thêm thông tin trưởng đoàn / hành khách vào dbo.CHITIET_HANHKHACH
    const passengerList = Array.isArray(passengers) && passengers.length > 0
      ? passengers
      : [{ name: nameStr, phone: phoneStr }];

    for (const pax of passengerList) {
      const hkReq = makeRequest(tx);
      hkReq.input('mdt', mssql.Int, maDatTour);
      hkReq.input('ht', mssql.NVarChar(100), String(pax.name || pax.fullName || nameStr).slice(0, 100));
      hkReq.input('sdt', mssql.VarChar(15), String(pax.phone || phoneStr).slice(0, 15));
      await hkReq.query(`
        INSERT INTO dbo.CHITIET_HANHKHACH (MaDatTour, HoTen, SoDienThoai)
        VALUES (@mdt, @ht, @sdt)
      `);
    }

    // 5. Ghi nhận nhật ký liên kết External ID
    const aReq = makeRequest(tx);
    aReq.input('uid', mssql.Int, maKhachHang);
    aReq.input('hd', mssql.NVarChar(100), 'BOOKING_SQLSERVER_CREATED');
    aReq.input('moi', mssql.NVarChar(mssql.MAX), JSON.stringify({
      maDatTour,
      maChuyen,
      bookingRef,
      bookingId,
      requestedSeats,
      totalPrice,
      voucherCode
    }));
    await aReq.query(`
      INSERT INTO dbo.AUDITLOG (MaNguoiThucHien, HanhDong, DuLieuCu, DuLieuMoi, ThoiGian)
      VALUES (@uid, @hd, NULL, @moi, GETDATE())
    `);

    // Lấy lại số liệu chỗ cập nhật nhất từ SQL Server trong cùng transaction (tránh đọc bị khóa)
    const checkReq = makeRequest(tx);
    checkReq.input('mc', mssql.Int, maChuyen);
    const postRes = await checkReq.query(`
      SELECT SoChoToiDa, SoChoDaDat, TrangThaiChuyen FROM dbo.CHUYENKHOIHANH WHERE MaChuyen = @mc
    `);
    const postRow = postRes.recordset[0] || {};

    if (!isExternalTx) {
      await tx.commit();
      console.log(`[SQL SERVER] COMMITTED CREATE dbo.DATTOUR (MaDatTour: ${maDatTour}, MaChuyen: ${maChuyen}, Khách: ${requestedSeats})`);
    }

    return {
      success: true,
      maDatTour,
      maChuyen,
      totalSeats: postRow.SoChoToiDa,
      reservedSeats: postRow.SoChoDaDat,
      availableSeats: Math.max(0, postRow.SoChoToiDa - postRow.SoChoDaDat),
      trangThaiChuyen: postRow.TrangThaiChuyen
    };
  } catch (err) {
    if (!isExternalTx) {
      await tx.rollback().catch(() => { });
    }
    console.error('[SQL SERVER] ROLLBACK CREATE BOOKING:', err.message);
    throw err;
  }
}

/**
 * 9. CANCEL BOOKING (Hủy đơn & hoàn trả số chỗ về dbo.CHUYENKHOIHANH)
 */
async function cancelBooking({ bookingRef, bookingId, scheduleId, seats = 1, userId = null, tourId = null }) {
  const p = await getPool();
  if (!p) throw new Error("SQL Server is unavailable.");

  const tx = new mssql.Transaction(p);
  await tx.begin();
  try {
    const maChuyen = await resolveMaChuyen(p, scheduleId, tourId);
    const findReq = new mssql.Request(tx);
    findReq.input('bookingRef', mssql.VarChar(30), bookingRef || null);
    findReq.input('bookingId', mssql.NVarChar(36), bookingId || null);
    findReq.input('scheduleId', mssql.Int, maChuyen);
    const findRes = await findReq.query(`
      SELECT TOP 1 MaDatTour
      FROM dbo.DATTOUR WITH (UPDLOCK, HOLDLOCK)
      WHERE (@bookingRef IS NOT NULL AND Reference = @bookingRef)
         OR (@bookingId IS NOT NULL AND BookingId = @bookingId)
      ORDER BY MaDatTour DESC
    `);
    const maDatTour = findRes.recordset?.[0]?.MaDatTour;
    if (!maDatTour) throw new Error("Không tìm thấy đơn đặt tour trên SQL Server.");

    const uReq = new mssql.Request(tx);
    uReq.input('mdt', mssql.Int, maDatTour);
    uReq.input('reason', mssql.NVarChar(1000), "Đơn đã hủy");
    await uReq.query(`
      UPDATE dbo.DATTOUR
      SET TrangThaiDat = N'Đã hủy', CancellationReason = @reason, UpdatedAt = SYSUTCDATETIME()
      WHERE MaDatTour = @mdt AND TrangThaiDat <> N'Đã hủy'
    `);

    const aReq = new mssql.Request(tx);
    aReq.input('uid', mssql.Int, userId ? Number(userId) || null : null);
    aReq.input('hd', mssql.NVarChar(100), 'BOOKING_SQLSERVER_CANCELLED');
    aReq.input('moi', mssql.NVarChar(mssql.MAX), JSON.stringify({ bookingRef, bookingId, scheduleId, seats }));
    await aReq.query(`
      INSERT INTO dbo.AUDITLOG (MaNguoiThucHien, HanhDong, DuLieuCu, DuLieuMoi, ThoiGian)
      VALUES (@uid, @hd, NULL, @moi, GETDATE())
    `);

    await tx.commit();
    console.log(`[SQL SERVER] COMMITTED CANCEL BOOKING (${bookingRef || bookingId}) -> Released ${seats} seats on schedule ${scheduleId}`);
    return { success: true };
  } catch (err) {
    await tx.rollback().catch(() => { });
    console.error('[SQL SERVER] ROLLBACK CANCEL BOOKING:', err.message);
    throw err;
  }
}

async function createRefundRequest({ bookingId, bookingRef, reason = "", bankInfo = {}, userId }) {
  const p = await getPool();
  if (!p) throw new Error("SQL Server is unavailable.");
  const bank = bankInfo && typeof bankInfo === "object" ? bankInfo : {};
  const bankBin = String(bank.bankBin || "").trim();
  const bankName = String(bank.bankName || "").trim();
  const accountNumber = String(bank.accountNumber || "").replace(/\s+/g, "");
  const accountName = String(bank.accountName || "").trim();
  if (!/^\d{6}$/.test(bankBin) || !bankName || bankName.length > 100 ||
      !/^[A-Za-z0-9]{4,19}$/.test(accountNumber) || !accountName || accountName.length > 70) {
    const error = new Error("Vui lòng cung cấp ngân hàng, số tài khoản và tên chủ tài khoản nhận hoàn hợp lệ.");
    error.code = "REFUND_BANK_DETAILS_REQUIRED";
    throw error;
  }
  const refundReference = `RF${crypto.randomBytes(8).toString("hex").toUpperCase()}`;
  const req = p.request();
  req.input("bookingId", mssql.NVarChar(100), String(bookingId || ""));
  req.input("bookingRef", mssql.VarChar(30), bookingRef || null);
  const found = await req.query(`
    SELECT TOP (1) MaDatTour, MaKhachHang
    FROM dbo.DATTOUR
    WHERE BookingId = @bookingId OR Reference = @bookingId
       OR (@bookingRef IS NOT NULL AND Reference = @bookingRef)
    ORDER BY MaDatTour DESC
  `);
  const booking = found.recordset[0];
  if (!booking) throw new Error("Không tìm thấy đơn đặt tour trên SQL Server.");
  if (Number(userId) !== Number(booking.MaKhachHang)) {
    throw new Error("Đơn đặt tour không thuộc tài khoản yêu cầu.");
  }
  const refundReq = p.request();
  refundReq.input("MaDatTour", mssql.Int, booking.MaDatTour);
  refundReq.input("MaNguoiDung", mssql.Int, Number(userId));
  refundReq.input("LyDo", mssql.NVarChar(1000), String(reason || "Khách yêu cầu hoàn tiền"));
  refundReq.input("ThongTinNganHang", mssql.NVarChar(500), `${bankName} · ${accountNumber} · ${accountName}`);
  refundReq.input("BankBin", mssql.VarChar(6), bankBin);
  refundReq.input("BankName", mssql.NVarChar(100), bankName);
  refundReq.input("AccountNumber", mssql.VarChar(19), accountNumber);
  refundReq.input("AccountName", mssql.NVarChar(70), accountName);
  refundReq.input("RefundReference", mssql.VarChar(30), refundReference);
  refundReq.output("MaYeuCauMoi", mssql.BigInt);
  const result = await refundReq.execute("dbo.sp_TaoYeuCauHoanTien");
  return { success: true, requestId: result.output.MaYeuCauMoi, refundReference };
}

async function approveRefund({ bookingId, bookingRef, requestId = null, refundReference, amount, notes = "", userId }) {
  const p = await getPool();
  if (!p) throw new Error("SQL Server is unavailable.");
  const req = p.request();
  req.input("bookingId", mssql.NVarChar(100), String(bookingId || ""));
  req.input("bookingRef", mssql.VarChar(30), bookingRef || null);
  req.input("requestId", mssql.Int, requestId == null ? null : Number(requestId));
  const result = await req.query(`
    SELECT TOP (1) b.MaDatTour, r.MaYeuCau
    FROM dbo.DATTOUR AS b
    JOIN dbo.YEUCAU_HOANTIEN_DOILICH AS r ON r.MaDatTour = b.MaDatTour
    WHERE (b.BookingId = @bookingId OR b.Reference = @bookingId
       OR (@bookingRef IS NOT NULL AND b.Reference = @bookingRef))
      AND (@requestId IS NULL OR r.MaYeuCau = @requestId)
      AND r.LoaiYeuCau = N'HOAN_TIEN' AND r.TrangThai = N'CHO_DUYET'
    ORDER BY r.NgayTao DESC
  `);
  const pending = result.recordset[0];
  if (!pending) throw new Error("Không tìm thấy yêu cầu hoàn tiền đang chờ duyệt.");
  const approveReq = p.request();
  approveReq.input("MaYeuCau", mssql.BigInt, pending.MaYeuCau);
  approveReq.input("MaNguoiXuLy", mssql.Int, Number(userId) || null);
  approveReq.input("MaGiaoDichHoan", mssql.VarChar(100), String(refundReference));
  approveReq.input("GhiChu", mssql.NVarChar(1000), String(notes || ""));
  approveReq.input("SoTienHoan", mssql.Decimal(18, 2), amount == null ? null : Number(amount));
  const approved = await approveReq.execute("dbo.sp_DuyetHoanTien");
  return { success: true, ...(approved.recordset?.[0] || {}) };
}

async function expireUnpaidBookings(bookingId = null) {
  const p = await getPool();
  if (!p) throw new Error("SQL Server is unavailable.");
  const request = p.request();
  request.input("MaDatTour", mssql.Int, bookingId == null ? null : Number(bookingId));
  const result = await request.execute("dbo.sp_ExpireUnpaidBookings");
  return Number(result.recordset?.[0]?.ExpiredCount || 0);
}

/**
 * 10. RECORD PAYMENT (Ghi nhận thanh toán vào dbo.THANHTOAN & cập nhật dbo.DATTOUR)
 */
async function recordPayment({ bookingId, bookingRef, method = "Chuyển khoản SePay", amount = 0, transactionCode = "", userId = null }) {
  const p = await getPool();
  if (!p) throw new Error("SQL Server is unavailable.");
  const tx = new mssql.Transaction(p);
  await tx.begin();
  try {
    const findReq = new mssql.Request(tx);
    findReq.input('bookingRef', mssql.VarChar(30), bookingRef || null);
    findReq.input('bookingId', mssql.NVarChar(36), bookingId || null);
    const findRes = await findReq.query(`
      SELECT TOP (1) MaDatTour, TongTien
      FROM dbo.DATTOUR WITH (UPDLOCK, HOLDLOCK)
      WHERE (@bookingRef IS NOT NULL AND Reference = @bookingRef)
         OR (@bookingId IS NOT NULL AND BookingId = @bookingId)
      ORDER BY MaDatTour DESC
    `);
    const booking = findRes.recordset[0];
    if (!booking) throw new Error("Không tìm thấy đơn đặt tour trên SQL Server.");

    const paymentRequest = new mssql.Request(tx);
    paymentRequest.input('MaDatTour', mssql.Int, booking.MaDatTour);
    paymentRequest.input('PhuongThuc', mssql.NVarChar(50), String(method).slice(0, 50));
    paymentRequest.input('SoTien', mssql.Decimal(18, 2), Number(amount) || Number(booking.TongTien));
    paymentRequest.input('MaGiaoDich', mssql.VarChar(100), String(transactionCode || bookingRef || "TX-" + Date.now()).slice(0, 100));
    paymentRequest.input('MaAdmin', mssql.Int, Number(userId) || null);
    await paymentRequest.execute("dbo.sp_XacNhanThanhToanDonTour");

    await tx.commit();
    console.log(`[SQL SERVER] COMMITTED PAYMENT (MaDatTour: ${booking.MaDatTour}, Ref: ${bookingRef || bookingId}, Amount: ${amount})`);
    return { success: true, maDatTour: booking.MaDatTour };
  } catch (err) {
    await tx.rollback().catch(() => { });
    console.error('[SQL SERVER] ROLLBACK PAYMENT:', err.message);
    throw err;
  }
}

/**
 * 11. CREATE REVIEW (Thêm đánh giá vào dbo.DANHGIA)
 */
async function createReview({ tourId, bookingId, rating = 5, content = "", image = "", userId }) {
  const p = await getPool();
  if (!p) throw new Error("SQL Server is unavailable.");
  if (!bookingId || !userId) throw new Error("A completed booking owned by the current user is required.");

  const tx = new mssql.Transaction(p);
  await tx.begin();
  try {
    const maTour = tourId ? await resolveMaTour(p, tourId) : null;
    const bookingRequest = new mssql.Request(tx);
    bookingRequest.input('bookingId', mssql.NVarChar(100), String(bookingId));
    bookingRequest.input('userId', mssql.Int, Number(userId));
    bookingRequest.input('maTour', mssql.Int, maTour);
    const bookingResult = await bookingRequest.query(`
      SELECT TOP (1) b.MaDatTour
      FROM dbo.DATTOUR AS b WITH (UPDLOCK, HOLDLOCK)
      JOIN dbo.CHUYENKHOIHANH AS c ON c.MaChuyen = b.MaChuyen
      WHERE (b.BookingId = @bookingId OR b.Reference = @bookingId
             OR b.MaDatTour = TRY_CONVERT(INT, @bookingId))
        AND b.MaKhachHang = @userId
        AND b.TrangThaiDat = N'Đã hoàn thành'
        AND (@maTour IS NULL OR c.MaTour = @maTour)
        AND NOT EXISTS (SELECT 1 FROM dbo.DANHGIA AS r WHERE r.MaDatTour = b.MaDatTour)
    `);
    const maDatTour = bookingResult.recordset[0]?.MaDatTour;
    if (!maDatTour) throw new Error("Không tìm thấy đơn hoàn thành của tài khoản này hoặc đơn đã được đánh giá.");

    const starCount = Number(rating);
    if (!Number.isInteger(starCount) || starCount < 1 || starCount > 5) {
      throw new Error("Rating must be an integer from 1 to 5.");
    }
    const rReq = new mssql.Request(tx);
    rReq.input('mdt', mssql.Int, maDatTour);
    rReq.input('star', mssql.TinyInt, starCount);
    rReq.input('nd', mssql.NVarChar(2000), String(content || "Chuyến đi tuyệt vời!").slice(0, 2000));
    rReq.input('img', mssql.NVarChar(500), image ? String(image).slice(0, 500) : null);
    const rRes = await rReq.query(`
      INSERT INTO dbo.DANHGIA (MaDatTour, SoSao, NoiDung, HinhAnh, NgayDanhGia, TrangThaiHienThi, PhanHoiAdmin)
      VALUES (@mdt, @star, @nd, @img, GETDATE(), 1, NULL);
      SELECT CAST(SCOPE_IDENTITY() AS INT) AS MaDanhGia;
    `);

    const maDanhGia = rRes.recordset?.[0]?.MaDanhGia;

    const aReq = new mssql.Request(tx);
    aReq.input('uid', mssql.Int, userId ? Number(userId) || null : null);
    aReq.input('hd', mssql.NVarChar(100), 'REVIEW_SQLSERVER_CREATED');
    aReq.input('moi', mssql.NVarChar(mssql.MAX), JSON.stringify({ maDanhGia, maDatTour, tourId, rating: starCount, content }));
    await aReq.query(`
      INSERT INTO dbo.AUDITLOG (MaNguoiThucHien, HanhDong, DuLieuCu, DuLieuMoi, ThoiGian)
      VALUES (@uid, @hd, NULL, @moi, GETDATE())
    `);

    await tx.commit();
    console.log(`[SQL SERVER] COMMITTED REVIEW (MaDanhGia: ${maDanhGia}, MaDatTour: ${maDatTour}, Stars: ${starCount})`);
    return { success: true, maDanhGia, maDatTour, stars: starCount };
  } catch (err) {
    await tx.rollback().catch(() => { });
    console.error('[SQL SERVER] ROLLBACK REVIEW:', err.message);
    throw err;
  }
}

/**
 * 12. GET REVIEWS (Lấy danh sách đánh giá từ dbo.DANHGIA)
 */
async function getReviews(tourId = null) {
  const p = await getPool();
  if (!p) throw new Error("SQL Server is unavailable.");
  let maTour = null;
  if (tourId) maTour = await resolveMaTour(p, tourId);
  const req = p.request();
  req.input('mt', mssql.Int, maTour);
  const res = await req.query(`
      SELECT dg.MaDanhGia, dg.MaDatTour, dg.SoSao, dg.NoiDung, dg.HinhAnh, dg.NgayDanhGia,
             dg.TrangThaiHienThi, dg.PhanHoiAdmin,
             dt.MaKhachHang, nd.HoTen AS TenKhachHang,
             ck.MaTour, t.TenTour
      FROM dbo.DANHGIA dg
      JOIN dbo.DATTOUR dt ON dg.MaDatTour = dt.MaDatTour
      JOIN dbo.CHUYENKHOIHANH ck ON dt.MaChuyen = ck.MaChuyen
      JOIN dbo.TOUR t ON ck.MaTour = t.MaTour
      LEFT JOIN dbo.NGUOIDUNG nd ON dt.MaKhachHang = nd.MaNguoiDung
      WHERE (@mt IS NULL OR ck.MaTour = @mt) AND dg.TrangThaiHienThi = 1
      ORDER BY dg.NgayDanhGia DESC
  `);
  return res.recordset.map(r => ({
    id: r.MaDanhGia,
    bookingId: r.MaDatTour,
    tourId: r.MaTour,
    tourTitle: r.TenTour,
    rating: r.SoSao,
    comment: r.NoiDung,
    image: r.HinhAnh,
    customerName: r.TenKhachHang || "Khách Hàng Delta Travel",
    createdAt: r.NgayDanhGia,
    adminReply: r.PhanHoiAdmin
  }));
}

/**
 * 13. ARTICLES CRUD (Quản lý bài viết trên dbo.BAIVIET_QUANGBA)
 */
async function getArticles() {
  const p = await getPool();
  if (!p) throw new Error("SQL Server is unavailable.");
  const res = await p.request().query(`
      SELECT b.MaBaiViet, b.TieuDe, b.Slug, b.TomTat, b.NoiDung, b.HinhAnhDaiDien,
             b.LuotXem, b.NgayTao, b.TrangThai, b.MaNguoiDang, u.HoTen AS NguoiDang
      FROM dbo.BAIVIET_QUANGBA b
      LEFT JOIN dbo.NGUOIDUNG u ON b.MaNguoiDang = u.MaNguoiDung
      WHERE b.TrangThai = 1
      ORDER BY b.NgayTao DESC
  `);
  return res.recordset.map(r => ({
    id: r.MaBaiViet,
    title: r.TieuDe,
    slug: r.Slug || String(r.MaBaiViet),
    summary: r.TomTat,
    content: r.NoiDung,
    image: r.HinhAnhDaiDien,
    views: r.LuotXem,
    author: r.NguoiDang || "Delta Travel",
    createdAt: r.NgayTao
  }));
}

async function createArticle({ title, slug = "", summary = "", content = "", image = "", authorId = 1 }) {
  const p = await getPool();
  if (!p) throw new Error("SQL Server is unavailable.");
  const tx = new mssql.Transaction(p);
  await tx.begin();
  try {
    const req = new mssql.Request(tx);
    req.input('td', mssql.NVarChar(200), String(title || "Bài viết mới").slice(0, 200));
    req.input('slug', mssql.VarChar(200), String(slug || "bai-viet-" + Date.now()).slice(0, 200));
    req.input('tt', mssql.NVarChar(500), String(summary || "").slice(0, 500));
    req.input('nd', mssql.NVarChar(mssql.MAX), String(content || ""));
    req.input('img', mssql.VarChar(500), image ? String(image).slice(0, 500) : null);
    req.input('ndang', mssql.Int, Number(authorId) || 1);
    const res = await req.query(`
      INSERT INTO dbo.BAIVIET_QUANGBA (TieuDe, Slug, TomTat, NoiDung, HinhAnhDaiDien, LuotXem, NgayTao, TrangThai, MaNguoiDang)
      VALUES (@td, @slug, @tt, @nd, @img, 0, GETDATE(), 1, @ndang);
      SELECT CAST(SCOPE_IDENTITY() AS INT) AS MaBaiViet;
    `);
    const newId = res.recordset[0].MaBaiViet;

    const aReq = new mssql.Request(tx);
    aReq.input('uid', mssql.Int, Number(authorId) || 1);
    aReq.input('hd', mssql.NVarChar(100), 'ARTICLE_SQLSERVER_CREATED');
    aReq.input('moi', mssql.NVarChar(mssql.MAX), JSON.stringify({ newId, title, slug }));
    await aReq.query(`
      INSERT INTO dbo.AUDITLOG (MaNguoiThucHien, HanhDong, DuLieuCu, DuLieuMoi, ThoiGian)
      VALUES (@uid, @hd, NULL, @moi, GETDATE())
    `);

    await tx.commit();
    console.log(`[SQL SERVER] COMMITTED CREATE dbo.BAIVIET_QUANGBA (MaBaiViet: ${newId})`);
    return { success: true, id: newId };
  } catch (err) {
    await tx.rollback().catch(() => { });
    console.error('[SQL SERVER] ROLLBACK CREATE ARTICLE:', err.message);
    throw err;
  }
}

async function updateArticle(articleId, { title, slug, summary, content, image, active = 1 }, userId = null) {
  const p = await getPool();
  if (!p) throw new Error("SQL Server is unavailable.");
  const idNum = Number(articleId);
  const tx = new mssql.Transaction(p);
  await tx.begin();
  try {
    const req = new mssql.Request(tx);
    req.input('id', mssql.Int, idNum);
    req.input('td', mssql.NVarChar(200), title ? String(title).slice(0, 200) : null);
    req.input('slug', mssql.VarChar(200), slug ? String(slug).slice(0, 200) : null);
    req.input('tt', mssql.NVarChar(500), summary != null ? String(summary).slice(0, 500) : null);
    req.input('nd', mssql.NVarChar(mssql.MAX), content != null ? String(content) : null);
    req.input('img', mssql.VarChar(500), image != null ? String(image).slice(0, 500) : null);
    req.input('tt_val', mssql.Bit, active ? 1 : 0);
    await req.query(`
      UPDATE dbo.BAIVIET_QUANGBA
      SET TieuDe = COALESCE(@td, TieuDe),
          Slug = COALESCE(@slug, Slug),
          TomTat = COALESCE(@tt, TomTat),
          NoiDung = COALESCE(@nd, NoiDung),
          HinhAnhDaiDien = COALESCE(@img, HinhAnhDaiDien),
          TrangThai = @tt_val
      WHERE MaBaiViet = @id
    `);

    const aReq = new mssql.Request(tx);
    aReq.input('uid', mssql.Int, userId ? Number(userId) || 1 : 1);
    aReq.input('hd', mssql.NVarChar(100), 'ARTICLE_SQLSERVER_UPDATED');
    aReq.input('moi', mssql.NVarChar(mssql.MAX), JSON.stringify({ id: idNum, title, slug }));
    await aReq.query(`
      INSERT INTO dbo.AUDITLOG (MaNguoiThucHien, HanhDong, DuLieuCu, DuLieuMoi, ThoiGian)
      VALUES (@uid, @hd, NULL, @moi, GETDATE())
    `);

    await tx.commit();
    return { success: true, id: idNum };
  } catch (err) {
    await tx.rollback().catch(() => {});
    throw err;
  }
}

async function deleteArticle(articleId, userId = null) {
  const p = await getPool();
  if (!p) throw new Error("SQL Server is unavailable.");
  const idNum = Number(articleId);
  const tx = new mssql.Transaction(p);
  await tx.begin();
  try {
    const req = new mssql.Request(tx);
    req.input('id', mssql.Int, idNum);
    await req.query(`UPDATE dbo.BAIVIET_QUANGBA SET TrangThai = 0 WHERE MaBaiViet = @id`);

    const aReq = new mssql.Request(tx);
    aReq.input('uid', mssql.Int, userId ? Number(userId) || 1 : 1);
    aReq.input('hd', mssql.NVarChar(100), 'ARTICLE_SQLSERVER_DELETED');
    aReq.input('moi', mssql.NVarChar(mssql.MAX), JSON.stringify({ id: idNum }));
    await aReq.query(`
      INSERT INTO dbo.AUDITLOG (MaNguoiThucHien, HanhDong, DuLieuCu, DuLieuMoi, ThoiGian)
      VALUES (@uid, @hd, NULL, @moi, GETDATE())
    `);

    await tx.commit();
    return { success: true, id: idNum };
  } catch (err) {
    await tx.rollback().catch(() => {});
    throw err;
  }
}

/**
 * 14. CATEGORIES (Quản lý danh mục trên dbo.DANHMUC)
 */
async function getCategories() {
  const p = await getPool();
  if (!p) throw new Error("SQL Server is unavailable.");
  const res = await p.request().query('SELECT MaDanhMuc, TenDanhMuc, MoTa FROM dbo.DANHMUC ORDER BY MaDanhMuc ASC');
  return res.recordset.map(r => ({
    id: r.MaDanhMuc,
    name: r.TenDanhMuc,
    description: r.MoTa
  }));
}

/**
 * 15. TOUR IMAGES (Đồng bộ ảnh vào dbo.HINHANH_TOUR)
 */
async function syncTourImages(maTour, images = []) {
  const p = await getPool();
  if (!p) throw new Error("SQL Server is unavailable.");
  if (!maTour || !Array.isArray(images)) throw new TypeError("Tour and image list are required.");
  const cleanImages = images.slice(0, 12).filter(image =>
    typeof image === "string" && image.length > 0 && image.length <= 500 && !image.startsWith("data:image/")
  );
  const tx = new mssql.Transaction(p);
  await tx.begin();
  try {
    await replaceTourImages(tx, maTour, cleanImages);
    await tx.commit();
  } catch (error) {
    await tx.rollback().catch(() => {});
    throw error;
  }
}

module.exports = {
  getPool,
  setPool,
  closePool,
  getLastError,
  resolveMaTour,
  resolveMaChuyen,
  updateTour,
  replaceTourDetails,
  createTour,
  deleteTour,
  createSchedule,
  updateSchedule,
  deleteSchedule,
  createBooking,
  cancelBooking,
  createRefundRequest,
  approveRefund,
  expireUnpaidBookings,
  recordPayment,
  createReview,
  getReviews,
  getArticles,
  createArticle,
  updateArticle,
  deleteArticle,
  getCategories,
  syncTourImages
};
