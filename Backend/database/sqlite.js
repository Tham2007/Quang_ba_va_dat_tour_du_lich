const fs = require("fs");
const path = require("path");
const crypto = require("node:crypto");
const { DatabaseSync } = require("node:sqlite");
const { DB_PATH } = require("../config/env");
const { hashPassword } = require("../utils/crypto");

if (!fs.existsSync(path.dirname(DB_PATH))) {
  fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });
}

const db = new DatabaseSync(DB_PATH);
db.exec(`
  PRAGMA busy_timeout = 5000;
  PRAGMA foreign_keys = ON;
  PRAGMA journal_mode = WAL;
  PRAGMA synchronous = NORMAL;
`);

function initDatabase() {
  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      full_name TEXT NOT NULL,
      email TEXT UNIQUE NOT NULL,
      phone TEXT UNIQUE NOT NULL,
      password_hash TEXT NOT NULL,
      role TEXT DEFAULT 'CUSTOMER',
      active INTEGER DEFAULT 1,
      avatar TEXT DEFAULT NULL,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS sessions (
      token_hash TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      csrf_hash TEXT NOT NULL,
      expires_at TEXT NOT NULL,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS tours (
      id TEXT PRIMARY KEY,
      slug TEXT UNIQUE NOT NULL,
      title TEXT NOT NULL,
      region TEXT NOT NULL,
      duration TEXT NOT NULL,
      departure TEXT NOT NULL,
      transport TEXT NOT NULL,
      image TEXT NOT NULL,
      description TEXT DEFAULT '',
      itinerary_json TEXT DEFAULT '[]',
      price INTEGER NOT NULL,
      original_price INTEGER NOT NULL,
      flash_sale INTEGER DEFAULT 0,
      active INTEGER DEFAULT 1,
      updated_at TEXT DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS tour_cost_items (
      id TEXT PRIMARY KEY,
      tour_id TEXT NOT NULL REFERENCES tours(id) ON DELETE CASCADE,
      category TEXT NOT NULL,
      name TEXT NOT NULL,
      notes TEXT DEFAULT '',
      amount_per_person INTEGER NOT NULL CHECK (amount_per_person >= 0)
    );

    CREATE TABLE IF NOT EXISTS itinerary_items (
      id TEXT PRIMARY KEY,
      tour_id TEXT NOT NULL REFERENCES tours(id) ON DELETE CASCADE,
      day_number INTEGER NOT NULL CHECK (day_number > 0),
      sequence INTEGER NOT NULL CHECK (sequence > 0),
      category TEXT NOT NULL,
      title TEXT NOT NULL,
      description TEXT DEFAULT '',
      location TEXT DEFAULT '',
      start_time TEXT,
      UNIQUE (tour_id, day_number, sequence)
    );

    CREATE TABLE IF NOT EXISTS schedules (
      id TEXT PRIMARY KEY,
      tour_id TEXT NOT NULL,
      departure_at TEXT NOT NULL,
      total_seats INTEGER NOT NULL,
      reserved_seats INTEGER DEFAULT 0,
      active INTEGER DEFAULT 1,
      FOREIGN KEY(tour_id) REFERENCES tours(id) ON DELETE RESTRICT
    );

    CREATE TABLE IF NOT EXISTS bookings (
      id TEXT PRIMARY KEY,
      reference TEXT UNIQUE NOT NULL,
      user_id TEXT NOT NULL,
      schedule_id TEXT NOT NULL,
      idempotency_key TEXT,
      payload_fingerprint TEXT,
      tour_title TEXT NOT NULL,
      customer_name TEXT NOT NULL,
      customer_phone TEXT NOT NULL,
      customer_email TEXT NOT NULL,
      note TEXT DEFAULT '',
      adults INTEGER NOT NULL,
      children INTEGER NOT NULL,
      infants INTEGER NOT NULL,
      seats_held INTEGER NOT NULL,
      unit_price INTEGER NOT NULL,
      subtotal_price INTEGER DEFAULT 0,
      discount_amount INTEGER DEFAULT 0,
      voucher_code TEXT DEFAULT NULL,
      voucher_name TEXT DEFAULT NULL,
      total_price INTEGER NOT NULL,
      status TEXT DEFAULT 'PENDING_PAYMENT',
      expires_at TEXT NOT NULL,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT DEFAULT CURRENT_TIMESTAMP,
      payment_evidence TEXT,
      payment_confirmed_at TEXT,
      cancellation_reason TEXT,
      FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE RESTRICT,
      FOREIGN KEY(schedule_id) REFERENCES schedules(id) ON DELETE RESTRICT
    );

    CREATE TABLE IF NOT EXISTS vouchers (
      id TEXT PRIMARY KEY,
      code TEXT UNIQUE NOT NULL,
      name TEXT NOT NULL,
      description TEXT DEFAULT '',
      discount_type TEXT NOT NULL CHECK (discount_type IN ('percent', 'fixed')),
      discount_value INTEGER NOT NULL CHECK (discount_value > 0),
      max_discount INTEGER DEFAULT NULL,
      min_order_value INTEGER DEFAULT 0,
      scope_type TEXT DEFAULT 'all' CHECK (scope_type IN ('all', 'region', 'tours')),
      scope_regions_json TEXT DEFAULT '[]',
      scope_tour_ids_json TEXT DEFAULT '[]',
      start_at TEXT NOT NULL,
      end_at TEXT NOT NULL,
      usage_limit INTEGER DEFAULT 100,
      used_count INTEGER DEFAULT 0,
      per_user_limit INTEGER DEFAULT 1,
      target_audience TEXT DEFAULT 'all' CHECK (target_audience IN ('all', 'new_customer', 'logged_in')),
      active INTEGER DEFAULT 1,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS voucher_redemptions (
      id TEXT PRIMARY KEY,
      voucher_id TEXT NOT NULL REFERENCES vouchers(id) ON DELETE CASCADE,
      voucher_code TEXT NOT NULL,
      booking_id TEXT NOT NULL REFERENCES bookings(id) ON DELETE CASCADE,
      user_id TEXT NOT NULL,
      customer_email TEXT DEFAULT '',
      customer_phone TEXT DEFAULT '',
      discount_amount INTEGER NOT NULL DEFAULT 0,
      status TEXT DEFAULT 'ACTIVE',
      created_at TEXT DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS favorites (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      tour_id TEXT NOT NULL,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      UNIQUE(user_id, tour_id),
      FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE,
      FOREIGN KEY(tour_id) REFERENCES tours(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS audit_events (
      id TEXT PRIMARY KEY,
      actor_id TEXT NOT NULL,
      event_type TEXT NOT NULL,
      subject_id TEXT NOT NULL,
      details TEXT DEFAULT '{}',
      created_at TEXT DEFAULT CURRENT_TIMESTAMP
    );
  `);
  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_sessions_user_id ON sessions(user_id);
    CREATE INDEX IF NOT EXISTS idx_schedules_tour_departure ON schedules(tour_id, departure_at);
    CREATE INDEX IF NOT EXISTS idx_bookings_user_created ON bookings(user_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_bookings_schedule_id ON bookings(schedule_id);
    CREATE INDEX IF NOT EXISTS idx_bookings_idempotency ON bookings(user_id, idempotency_key);
    CREATE INDEX IF NOT EXISTS idx_voucher_redemptions_booking ON voucher_redemptions(booking_id);
    CREATE INDEX IF NOT EXISTS idx_voucher_redemptions_voucher_status ON voucher_redemptions(voucher_id, status);
    CREATE INDEX IF NOT EXISTS idx_favorites_tour_id ON favorites(tour_id);
    CREATE INDEX IF NOT EXISTS idx_audit_events_created ON audit_events(created_at DESC);
  `);

  // Đảm bảo có tài khoản Admin mặc định
  const adminEmail = "admin@deltatravel.vn";
  const existingAdmin = db.prepare("SELECT id FROM users WHERE email = ?").get(adminEmail);
  const now = new Date().toISOString();
  if (!existingAdmin) {
    db.prepare(`
      INSERT INTO users (id, full_name, email, phone, password_hash, role, active, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, 'ADMIN', 1, ?, ?)
    `).run(
      crypto.randomUUID(),
      "Admin Delta Travel",
      adminEmail,
      "0911223344",
      hashPassword("delta123"),
      now,
      now
    );
  }

  // Keep the admin portal's quick-login demo accounts valid for protected API actions.
  const demoAdmins = [
    ["USR-01", "Hồng Thắm", "hongtham@deltatravel.vn", "0901112233"],
    ["USR-02", "Lê Văn An", "an.levan@gmail.com", "0987654321"],
    ["USR-03", "Lê Hải Đăng", "haidang@deltatravel.vn", "0902223344"],
    ["USR-04", "Nguyễn Phúc", "nguyenphuc@deltatravel.vn", "0903334455"],
    ["USR-05", "Mạnh Lê", "manhle@deltatravel.vn", "0905556677"]
  ];
  const insertDemoAdmin = db.prepare(`
    INSERT INTO users (id, full_name, email, phone, password_hash, role, active, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, 'ADMIN', 1, ?, ?)
  `);
  for (const [id, fullName, email, phone] of demoAdmins) {
    const existing = db.prepare("SELECT id FROM users WHERE email = ?").get(email);
    if (!existing) {
      insertDemoAdmin.run(id, fullName, email, phone, hashPassword("password123"), now, now);
    }
  }

  // Đồng bộ VAT 10% thương mại cho các đơn hàng cũ (nếu có)
  try {
    db.prepare(`
      UPDATE bookings
      SET total_price = ROUND(subtotal_price - discount_amount + ROUND((subtotal_price - discount_amount) * 0.10))
      WHERE subtotal_price > 0 AND total_price = (subtotal_price - discount_amount)
    `).run();
  } catch (_) { }

  // Đảm bảo có đủ 16 tour thương mại chuẩn toàn quốc với bộ ảnh sắc nét
  const TOURS_16 = [
    {
      "id": "DL-HL01",
      "slug": "ha-long-lan-ha-cruise",
      "title": "Tour Du Thuyền 5 Sao Vịnh Hạ Long - Vịnh Lan Hạ",
      "region": "north",
      "duration": "3N2Đ",
      "price": 3890000,
      "original_price": 4890000,
      "seats": 100,
      "images": [
        "assets/images/tour-ha-long.jpg",
        "assets/images/luxury-cruise-view.jpg",
        "assets/images/halong.png",
        "assets/images/hero-bg.png"
      ],
      "departure": "Hà Nội (Xe Limousine đón tận nơi)",
      "transport": "Du thuyền 5* + Limousine VIP",
      "flash_sale": 1,
      "description": "Trải nghiệm du thuyền 5 sao đẳng cấp quốc tế trên vịnh Lan Hạ, chèo thuyền Kayak và ngắm hoàng hôn vịnh biển."
    },
    {
      "id": "DL-DN02",
      "slug": "da-nang-hoi-an-ba-na",
      "title": "Thiên Đường Miền Trung: Đà Nẵng - Cầu Vàng - Phố Cổ Hội An",
      "region": "central",
      "duration": "4N3Đ",
      "price": 4490000,
      "original_price": 5490000,
      "seats": 100,
      "images": [
        "assets/images/tour-da-nang.jpg",
        "assets/images/danang.png",
        "assets/images/tour-hue.jpg"
      ],
      "departure": "TP. Hồ Chí Minh / Hà Nội (Vé máy bay)",
      "transport": "Máy bay khứ hồi + Xe du lịch đời mới",
      "flash_sale": 1,
      "description": "Check-in Cầu Vàng Bà Nà Hills, dạo phố cổ Hội An thả đèn hoa đăng và tắm biển Mỹ Khê xinh đẹp."
    },
    {
      "id": "DL-PQ03",
      "slug": "phu-quoc-hon-thom-grand-world",
      "title": "Đảo Ngọc Phú Quốc - Cáp Treo Hòn Thơm - Grand World Không Ngủ",
      "region": "south",
      "duration": "3N2Đ",
      "price": 4690000,
      "original_price": 5990000,
      "seats": 100,
      "images": [
        "assets/images/tour-phu-quoc.jpg",
        "assets/images/phuquoc.png",
        "assets/images/tour-condao.jpg"
      ],
      "departure": "TP. Hồ Chí Minh / Hà Nội (Vé máy bay)",
      "transport": "Vé máy bay + Cano vượt biển + Xe VIP",
      "flash_sale": 1,
      "description": "Khám phá Grand World không ngủ, đi cáp treo vượt biển 3 dây dài nhất thế giới Hòn Thơm và lặn ngắm san hô."
    },
    {
      "id": "DL-DL04",
      "slug": "da-lat-tuyen-lam-cau-dat",
      "title": "Thành Phố Ngàn Hoa: Đà Lạt - Hồ Tuyền Lâm - Săn Mây Cầu Đất",
      "region": "central",
      "duration": "3N2Đ",
      "price": 2590000,
      "original_price": 3200000,
      "seats": 100,
      "images": [
        "assets/images/dalat.png",
        "assets/images/tour-nha-trang.jpg",
        "assets/images/tour-tay-ninh.jpg"
      ],
      "departure": "TP. Hồ Chí Minh / Hà Nội",
      "transport": "Xe Limousine phòng nằm cao cấp",
      "flash_sale": 0,
      "description": "Săn mây bình minh Cầu Đất, dạo hồ Tuyền Lâm mộng mơ, thưởng thức cà phê đồi và ẩm thực chợ đêm Đà Lạt."
    },
    {
      "id": "DL-SP05",
      "slug": "sapa-fansipan-cat-cat",
      "title": "Sa Pa Mờ Sương - Chinh Phục Đỉnh Fansipan - Bản Cát Cát",
      "region": "north",
      "duration": "3N2Đ",
      "price": 3190000,
      "original_price": 3990000,
      "seats": 100,
      "images": [
        "assets/images/tour-sapa.jpg",
        "assets/images/sapa.png",
        "assets/images/tour-mocchau.jpg"
      ],
      "departure": "Hà Nội (Xe Cabin Tình Yêu)",
      "transport": "Xe Cabin cao cấp + Tàu hỏa Mường Hoa",
      "flash_sale": 0,
      "description": "Chạm tay vào nóc nhà Đông Dương Fansipan, khám phá bản làng Cát Cát và đèo Ô Quy Hồ tráng lệ."
    },
    {
      "id": "DL-MT06",
      "slug": "mien-tay-cai-rang-tra-su",
      "title": "Sông Nước Miền Tây: Cần Thơ - Chợ Nổi Cái Răng - Rừng Tràm Trà Sư",
      "region": "south",
      "duration": "2N1Đ",
      "price": 1690000,
      "original_price": 2190000,
      "seats": 100,
      "images": [
        "assets/images/tour-can-tho.jpg",
        "assets/images/mientay.png",
        "assets/images/tour-tay-ninh.jpg"
      ],
      "departure": "TP. Hồ Chí Minh",
      "transport": "Xe du lịch máy lạnh + Xuồng ba lá",
      "flash_sale": 0,
      "description": "Khám phá nét văn hóa chợ nổi Cái Răng nhộn nhịp, len lỏi xuồng ba lá rừng tràm Trà Sư và thưởng thức trái cây miệt vườn."
    },
    {
      "id": "DL-NB07",
      "slug": "ninh-binh-trang-an-bai-dinh",
      "title": "Danh Thắng Ninh Bình: Quần Thể Tràng An - Chùa Bái Đính - Tam Cốc",
      "region": "north",
      "duration": "2N1Đ",
      "price": 1890000,
      "original_price": 2450000,
      "seats": 100,
      "images": [
        "assets/images/tour-ninh-binh.jpg",
        "assets/images/tour-ha-long.jpg",
        "assets/images/halong.png"
      ],
      "departure": "Hà Nội (Đón tận nơi phố cổ)",
      "transport": "Xe Limousine VIP + Thuyền nan",
      "flash_sale": 1,
      "description": "Du ngoạn di sản thế giới Tràng An bằng thuyền nan, chiêm bái đại tự Bái Đính và ngắm non nước Tam Cốc Bích Động."
    },
    {
      "id": "DL-HG08",
      "slug": "ha-giang-dong-van-ma-pi-leng",
      "title": "Kỳ Vĩ Cực Bắc: Hà Giang - Cao Nguyên Đá Đồng Văn - Đèo Mã Pí Lèng",
      "region": "north",
      "duration": "3N2Đ",
      "price": 2890000,
      "original_price": 3500000,
      "seats": 100,
      "images": [
        "assets/images/tour-hagiang.jpg",
        "assets/images/tour-caobang.jpg",
        "assets/images/tour-sapa.jpg"
      ],
      "departure": "Hà Nội",
      "transport": "Xe giường nằm cao cấp + Xe du lịch cung đèo",
      "flash_sale": 0,
      "description": "Vượt tứ đại đỉnh đèo Mã Pí Lèng, ngắm hẻm vực Tu Sản - sông Nho Quế xanh ngắt và chạm mốc Cột cờ Lũng Cú."
    },
    {
      "id": "DL-CB09",
      "slug": "cao-bang-ban-gioc-pac-bo",
      "title": "Đông Bắc Hùng Vĩ: Cao Bằng - Thác Bản Giốc - Suối Lê Nin - Pác Bó",
      "region": "north",
      "duration": "3N2Đ",
      "price": 2790000,
      "original_price": 3400000,
      "seats": 100,
      "images": [
        "assets/images/tour-caobang.jpg",
        "assets/images/tour-hagiang.jpg",
        "assets/images/tour-ninh-binh.jpg"
      ],
      "departure": "Hà Nội",
      "transport": "Xe du lịch đời mới",
      "flash_sale": 0,
      "description": "Chiêm ngưỡng thác nước tự nhiên lớn nhất Đông Nam Á Bản Giốc, khám phá động Ngườm Ngao và suối Lê Nin trong vắt."
    },
    {
      "id": "DL-MC10",
      "slug": "moc-chau-doi-che-dai-yem",
      "title": "Thảo Nguyên Mộc Châu - Đồi Chè Trái Tim - Thác Dải Yếm - Cầu Kính",
      "region": "north",
      "duration": "2N1Đ",
      "price": 1590000,
      "original_price": 2100000,
      "seats": 100,
      "images": [
        "assets/images/tour-mocchau.jpg",
        "assets/images/tour-sapa.jpg",
        "assets/images/sapa.png"
      ],
      "departure": "Hà Nội",
      "transport": "Xe Limousine đời mới",
      "flash_sale": 1,
      "description": "Tận hưởng không khí trong lành đồi chè Ô Long trái tim, chinh phục cầu kính tình yêu và thác Dải Yếm thơ mộng."
    },
    {
      "id": "DL-HU11",
      "slug": "hue-dai-noi-song-huong",
      "title": "Di Sản Cố Đô Huế - Đại Nội Hoàng Cung - Ca Huế Sông Hương",
      "region": "central",
      "duration": "3N2Đ",
      "price": 2990000,
      "original_price": 3750000,
      "seats": 100,
      "images": [
        "assets/images/tour-hue.jpg",
        "assets/images/tour-da-nang.jpg",
        "assets/images/danang.png"
      ],
      "departure": "Đà Nẵng / Huế / TP.HCM",
      "transport": "Máy bay / Xe du lịch + Thuyền Rồng",
      "flash_sale": 0,
      "description": "Hành trình ngược dòng lịch sử triều Nguyễn: Đại Nội, lăng Khải Định, lăng Tự Đức và nghe ca Huế trên dòng Hương Giang."
    },
    {
      "id": "DL-NT12",
      "slug": "nha-trang-cam-ranh-vinwonders",
      "title": "Vịnh Biển Thiên Đường: Nha Trang - Vịnh Cam Ranh - Đảo Khỉ - VinWonders",
      "region": "central",
      "duration": "4N3Đ",
      "price": 3890000,
      "original_price": 4790000,
      "seats": 100,
      "images": [
        "assets/images/tour-nha-trang.jpg",
        "assets/images/tour-quynhon.jpg",
        "assets/images/tour-phuyen.jpg"
      ],
      "departure": "TP. Hồ Chí Minh / Hà Nội",
      "transport": "Máy bay khứ hồi + Cano cao tốc",
      "flash_sale": 1,
      "description": "Tắm biển vịnh Nha Trang top vịnh đẹp nhất thế giới, vui chơi không giới hạn VinWonders Hòn Tre và lặn biển san hô."
    },
    {
      "id": "DL-QN13",
      "slug": "quy-nhon-ky-co-eo-gio",
      "title": "Xứ Nẫu Kỳ Thú: Quy Nhơn - Kỳ Co - Eo Gió - Tháp Đôi Chăm Pa",
      "region": "central",
      "duration": "3N2Đ",
      "price": 3290000,
      "original_price": 4100000,
      "seats": 100,
      "images": [
        "assets/images/tour-quynhon.jpg",
        "assets/images/tour-phuyen.jpg",
        "assets/images/tour-nha-trang.jpg"
      ],
      "departure": "TP. Hồ Chí Minh / Hà Nội",
      "transport": "Máy bay khứ hồi + Cano lặn ngắm san hô",
      "flash_sale": 0,
      "description": "Đón bình minh tại Eo Gió - nơi ngắm hoàng hôn đẹp nhất Việt Nam, cano sang đảo thiên đường Kỳ Co biển xanh cát trắng."
    },
    {
      "id": "DL-PY14",
      "slug": "phu-yen-ganh-da-dia-bai-xep",
      "title": "Hoa Vàng Trên Cỏ Xanh: Phú Yên - Gành Đá Đĩa - Bãi Xép - Vịnh Vũng Rô",
      "region": "central",
      "duration": "3N2Đ",
      "price": 3190000,
      "original_price": 3950000,
      "seats": 100,
      "images": [
        "assets/images/tour-phuyen.jpg",
        "assets/images/tour-quynhon.jpg",
        "assets/images/tour-da-nang.jpg"
      ],
      "departure": "TP. Hồ Chí Minh / Hà Nội",
      "transport": "Máy bay khứ hồi + Xe du lịch",
      "flash_sale": 1,
      "description": "Check-in Gành Đá Đĩa kiệt tác tổ ong đá bazan núi lửa, ngắm Bãi Xép bối cảnh phim 'Hoa vàng trên cỏ xanh' và hải đăng Đại Lãnh."
    },
    {
      "id": "DL-TN15",
      "slug": "tay-ninh-nui-ba-den",
      "title": "Hành Hương Tâm Linh: Tây Ninh - Đỉnh Núi Bà Đen - Sun World - Tòa Thánh",
      "region": "south",
      "duration": "1N0Đ",
      "price": 990000,
      "original_price": 1350000,
      "seats": 100,
      "images": [
        "assets/images/tour-tay-ninh.jpg",
        "assets/images/mientay.png",
        "assets/images/tour-can-tho.jpg"
      ],
      "departure": "TP. Hồ Chí Minh",
      "transport": "Xe du lịch máy lạnh + Cáp treo Vân Sơn",
      "flash_sale": 1,
      "description": "Chinh phục nóc nhà Nam Bộ Núi Bà Đen bằng cáp treo Sun World hiện đại, chiêm bái tượng Phật Bà Tây Bổ Đà Sơn cao nhất châu Á."
    },
    {
      "id": "DL-CD16",
      "slug": "con-dao-dat-thieng-dam-trau",
      "title": "Hành Trình Về Vùng Đất Thiêng: Côn Đảo - Nghĩa Trang Hàng Dương - Bãi Đầm Trầu",
      "region": "south",
      "duration": "3N2Đ",
      "price": 5290000,
      "original_price": 6500000,
      "seats": 100,
      "images": [
        "assets/images/tour-condao.jpg",
        "assets/images/tour-phu-quoc.jpg",
        "assets/images/phuquoc.png"
      ],
      "departure": "TP. Hồ Chí Minh / Cần Thơ",
      "transport": "Vé máy bay / Tàu cao tốc 5 sao + Xe du lịch",
      "flash_sale": 0,
      "description": "Viếng mộ nữ anh hùng Võ Thị Sáu tại Nghĩa trang Hàng Dương, tham quan hệ thống nhà tù Côn Đảo và thư giãn tại bãi Đầm Trầu nước ngọc."
    }
  ];

  const upsertTour = db.prepare(`
    INSERT INTO tours (id, slug, title, region, duration, price, original_price, image, departure, transport, flash_sale, description, itinerary_json, active, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)
    ON CONFLICT(id) DO NOTHING
  `);

  const insertSchedule = db.prepare(`
    INSERT INTO schedules (id, tour_id, departure_at, total_seats, reserved_seats, active)
    VALUES (?, ?, ?, ?, 0, 1)
  `);

  // Nạp toàn bộ lịch trình 16 tour từ API/tours_itinerary.json
  let toursItineraryMap = {};
  try {
    const itinPath = path.join(__dirname, "API", "tours_itinerary.json");
    if (fs.existsSync(itinPath)) {
      toursItineraryMap = JSON.parse(fs.readFileSync(itinPath, "utf8"));
    }
  } catch (e) {
    console.warn("Lỗi đọc API/tours_itinerary.json:", e.message);
  }

  TOURS_16.forEach((t, i) => {
    const imagesJson = JSON.stringify(t.images);
    const tourItin = toursItineraryMap[t.id] || [];
    const itinJson = JSON.stringify(tourItin);

    upsertTour.run(t.id, t.slug, t.title, t.region, t.duration, t.price, t.original_price, imagesJson, t.departure, t.transport, t.flash_sale, t.description, itinJson, now);

    const schedCount = db.prepare("SELECT COUNT(*) AS count FROM schedules WHERE tour_id = ?").get(t.id).count;
    if (schedCount === 0) {
      [14 + i, 30 + i, 45 + i].forEach(days => {
        const d = new Date(Date.now() + days * 24 * 3600 * 1000);
        d.setUTCHours(2, 0, 0, 0);
        insertSchedule.run(crypto.randomUUID(), t.id, d.toISOString(), t.seats);
      });
    }
  });

  // Đảm bảo tour thử nghiệm DL-7809 (TEST - 5.000 đ) luôn sẵn sàng cho kiểm thử thanh toán
  const testTour = {
    id: "DL-7809",
    slug: "test",
    title: "TEST",
    region: "north",
    duration: "3N2Đ",
    price: 5000,
    original_price: 500000,
    seats: 23,
    images: ["assets/images/uploads/DL-7809_1794732708246.jpg", "assets/images/halong.png"],
    departure: "Hà Nội / TP.HCM",
    transport: "Xe du lịch đời mới / Máy bay",
    flash_sale: 1,
    description: "Tour thử nghiệm thanh toán tự động SePay MBBank với mức giá tượng trưng 5.000 VNĐ."
  };
  const testTourItin = [
    { day: 1, title: "Ngày 1: Khởi hành thử nghiệm", description: "Tập trung tại điểm hẹn, khởi hành chương trình tour trải nghiệm." },
    { day: 2, title: "Ngày 2: Trải nghiệm thực tế", description: "Tham quan các danh lam thắng cảnh và thưởng thức ẩm thực." },
    { day: 3, title: "Ngày 3: Mua sắm & Kết thúc", description: "Mua sắm đặc sản và trở về điểm đón ban đầu." }
  ];
  upsertTour.run(
    testTour.id, testTour.slug, testTour.title, testTour.region, testTour.duration,
    testTour.price, testTour.original_price, JSON.stringify(testTour.images),
    testTour.departure, testTour.transport, testTour.flash_sale, testTour.description,
    JSON.stringify(testTourItin), now
  );
  const testSchedCount = db.prepare("SELECT COUNT(*) AS count FROM schedules WHERE tour_id = ?").get(testTour.id).count;
  if (testSchedCount === 0) {
    [7, 14, 21].forEach(days => {
      const d = new Date(Date.now() + days * 24 * 3600 * 1000);
      d.setUTCHours(2, 0, 0, 0);
      insertSchedule.run(crypto.randomUUID(), testTour.id, d.toISOString(), testTour.seats);
    });
  }

  // Đồng bộ toàn diện vào bảng 3NF itinerary_items và cập nhật itinerary_json (chỉ áp dụng nếu chưa có lịch trình)
  Object.entries(toursItineraryMap).forEach(([tourId, itinList]) => {
    if (Array.isArray(itinList) && itinList.length > 0) {
      db.prepare("UPDATE tours SET itinerary_json = ? WHERE id = ? AND (itinerary_json IS NULL OR itinerary_json = '[]' OR itinerary_json = '')").run(JSON.stringify(itinList), tourId);
      const existingItinCount = db.prepare("SELECT COUNT(*) AS count FROM itinerary_items WHERE tour_id = ?").get(tourId).count;
      if (existingItinCount === 0) {
        const insertItinItem = db.prepare(`
          INSERT INTO itinerary_items (id, tour_id, day_number, sequence, category, title, description, location, start_time)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        `);
        itinList.forEach((d, dIdx) => {
          const dayNum = d.day || (dIdx + 1);
          if (d.morning) insertItinItem.run(`ITIN-${tourId}-${dayNum}-1`, tourId, dayNum, 1, "morning", d.title || `Ngày ${dayNum}`, d.morning, "", "08:00");
          if (d.afternoon) insertItinItem.run(`ITIN-${tourId}-${dayNum}-2`, tourId, dayNum, 2, "afternoon", d.title || `Ngày ${dayNum}`, d.afternoon, "", "14:00");
          if (d.evening) insertItinItem.run(`ITIN-${tourId}-${dayNum}-3`, tourId, dayNum, 3, "evening", d.title || `Ngày ${dayNum}`, d.evening, "", "19:00");
        });
      }
    }
  });

  try {
    db.exec("ALTER TABLE users ADD COLUMN avatar TEXT;");
  } catch (_) { }
  for (const alterSql of [
    "ALTER TABLE tours ADD COLUMN badge TEXT DEFAULT '';",
    "ALTER TABLE tours ADD COLUMN inclusions_json TEXT DEFAULT '[]';",
    "ALTER TABLE tours ADD COLUMN exclusions_json TEXT DEFAULT '[]';",
    "ALTER TABLE tours ADD COLUMN terms_json TEXT DEFAULT '[]';",
    "ALTER TABLE bookings ADD COLUMN subtotal_price INTEGER DEFAULT 0;",
    "ALTER TABLE bookings ADD COLUMN discount_amount INTEGER DEFAULT 0;",
    "ALTER TABLE bookings ADD COLUMN voucher_code TEXT DEFAULT NULL;",
    "ALTER TABLE bookings ADD COLUMN voucher_name TEXT DEFAULT NULL;"
  ]) {
    try {
      db.exec(alterSql);
    } catch (_) { }
  }

  // Khởi tạo danh sách mã ưu đãi thương mại mẫu với phạm vi & điều kiện tách biệt
  const voucherCount = db.prepare("SELECT COUNT(*) AS c FROM vouchers").get().c;
  if (voucherCount === 0) {
    const startDefault = new Date(Date.now() - 7 * 86400000).toISOString();
    const endDefault = new Date(Date.now() + 180 * 86400000).toISOString();
    const seedVouchers = [
      {
        id: "VCH-DELTA10",
        code: "DELTA10",
        name: "Ưu đãi khám phá Miền Bắc",
        description: "Giảm 10% (tối đa 1.000.000đ) cho tour Miền Bắc đơn từ 2.000.000đ",
        discountType: "percent",
        discountValue: 10,
        maxDiscount: 1000000,
        minOrderValue: 2000000,
        scopeType: "region",
        scopeRegions: ["north"],
        scopeTourIds: [],
        usageLimit: 100,
        perUserLimit: 1,
        targetAudience: "all"
      },
      {
        id: "VCH-HE2026",
        code: "HE2026",
        name: "Chào hè biển đảo Miền Trung & Nam",
        description: "Giảm trực tiếp 500.000đ cho các tour Đà Nẵng, Phú Quốc, Nha Trang, Quy Nhơn, Côn Đảo đơn từ 3.000.000đ",
        discountType: "fixed",
        discountValue: 500000,
        maxDiscount: null,
        minOrderValue: 3000000,
        scopeType: "tours",
        scopeRegions: [],
        scopeTourIds: ["DL-DN02", "DL-PQ03", "DL-NT12", "DL-QN13", "DL-CD16"],
        usageLimit: 50,
        perUserLimit: 1,
        targetAudience: "all"
      },
      {
        id: "VCH-VIPTOUR",
        code: "VIPTOUR",
        name: "Đặc quyền thành viên đăng nhập",
        description: "Giảm 15% (tối đa 1.500.000đ) cho thành viên đăng nhập đơn từ 5.000.000đ",
        discountType: "percent",
        discountValue: 15,
        maxDiscount: 1500000,
        minOrderValue: 5000000,
        scopeType: "all",
        scopeRegions: [],
        scopeTourIds: [],
        usageLimit: 30,
        perUserLimit: 1,
        targetAudience: "logged_in"
      },
      {
        id: "VCH-BANMOI",
        code: "BANMOI",
        name: "Quà tặng khách hàng mới",
        description: "Giảm 200.000đ cho khách hàng đặt tour lần đầu đơn từ 1.500.000đ",
        discountType: "fixed",
        discountValue: 200000,
        maxDiscount: null,
        minOrderValue: 1500000,
        scopeType: "all",
        scopeRegions: [],
        scopeTourIds: [],
        usageLimit: 100,
        perUserLimit: 1,
        targetAudience: "new_customer"
      },
      {
        id: "VCH-HL100K",
        code: "HALONG100K",
        name: "Ưu đãi Du Thuyền Hạ Long",
        description: "Giảm ngay 100.000đ riêng cho tour DL-HL01 đơn từ 1.000.000đ",
        discountType: "fixed",
        discountValue: 100000,
        maxDiscount: null,
        minOrderValue: 1000000,
        scopeType: "tours",
        scopeRegions: [],
        scopeTourIds: ["DL-HL01"],
        usageLimit: 50,
        perUserLimit: 2,
        targetAudience: "all"
      }
    ];
    const insertVoucher = db.prepare(`
      INSERT INTO vouchers (
        id, code, name, description, discount_type, discount_value, max_discount, min_order_value,
        scope_type, scope_regions_json, scope_tour_ids_json, start_at, end_at,
        usage_limit, used_count, per_user_limit, target_audience, active, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, 1, ?, ?)
    `);
    for (const v of seedVouchers) {
      insertVoucher.run(
        v.id, v.code, v.name, v.description, v.discountType, v.discountValue,
        v.maxDiscount, v.minOrderValue, v.scopeType,
        JSON.stringify(v.scopeRegions), JSON.stringify(v.scopeTourIds),
        startDefault, endDefault, v.usageLimit, v.perUserLimit, v.targetAudience, now, now
      );
    }
  }

  // Đồng bộ và nâng cấp trạng thái các đơn đặt hàng đã thanh toán bị hủy chuyển sang REFUND_PENDING (Chờ hoàn tiền)
  try {
    db.prepare(`
      UPDATE bookings
      SET status = 'REFUND_PENDING',
          cancellation_reason = COALESCE(cancellation_reason, 'Khách hủy trong 24h - Chờ hoàn tiền 100%')
      WHERE (reference = 'BK3887031139' OR (status = 'CANCELLED' AND (payment_evidence IS NOT NULL OR payment_confirmed_at IS NOT NULL)))
        AND status NOT IN ('REFUNDED')
    `).run();
  } catch (_) { }
}

initDatabase();


initDatabase();

module.exports = { db, initDatabase };
