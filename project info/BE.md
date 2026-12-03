# Tài Liệu Backend (BE) — Delta Travel 2.0

Backend nằm hoàn toàn trong thư mục `Backend/`, chạy bằng **Node.js (>= 22) + Express 5**, chia nhỏ thành từng lớp hạ tầng và mô-đun nghiệp vụ độc lập.

---

## 1. Cấu trúc mô-đun `Backend/`

```text
Backend/
├── server.js                           # Entry point Express, middleware, mount router & static Frontend
├── config/
│   └── env.js                          # Đọc .env và cấu hình PORT/HOST/SQL_SERVER_CONFIG
├── database/
│   ├── schema.sql                      # Schema/migration 16 bảng ERD + bảng hoàn tiền và session
│   ├── queries.sql                     # Các view truy vấn SQL Server
│   ├── programmability.sql             # Trigger và stored procedure nghiệp vụ
│   ├── sqlserver.js                    # Pool kết nối SQL Server và kiểm tra schema
│   ├── sqlserver_repository.js         # Repository đọc/ghi SQL Server
│   └── sqlserver_sync_service.js       # Transaction nghiệp vụ SQL Server; không dùng DB đồng bộ
├── middleware/
│   └── auth.js                         # Session, CSRF guard, requireAuth, requireAdmin
├── utils/
│   ├── crypto.js                       # Hash scrypt, token SHA-256, ký/xác thực session HMAC
│   ├── formatters.js                   # DTO serializers, tính giá, upload ảnh, audit log
│   └── mailer.js                       # Gửi email xác nhận đơn/thanh toán qua nodemailer
├── modules/
│   ├── auth/auth.routes.js             # Đăng ký, đăng nhập, hồ sơ, favorites qua SQL Server
│   ├── tours/tours.routes.js           # Public tours, lịch khởi hành, lịch trình, danh mục, bài viết, đánh giá
│   ├── booking/booking.routes.js       # Báo giá (/quote), đặt tour, xem đơn, gửi UNC (/pay), hủy đơn (/cancel)
│   ├── voucher/
│   │   ├── voucher.service.js          # Kiểm tra điều kiện & tính giảm giá voucher trong SQL Server
│   │   └── voucher.routes.js           # Public vouchers & Admin CRUD vouchers
│   ├── payment/payment.routes.js       # SePay Webhook MBBank và ghi nhận thanh toán SQL Server
│   ├── admin/admin.routes.js           # Quản trị metrics, audit, tours, schedules, bookings, refunds, articles, SQL Server
│   ├── ai/assistant.routes.js          # Trợ lý AI Concierge (Groq openai/gpt-oss-120b)
│   └── tunnel/tunnel.service.js        # Cloudflare Tunnel / Localtunnel tự động khi chạy local
└── tests/
    └── test_node_server.js             # Kiểm thử schema, mapping và chế độ SQL Server-only
```

---

## 2. Nhóm API Endpoints theo mô-đun

- **Auth & Favorites (`modules/auth/auth.routes.js`):** `/api/v1/auth/register`, `/login`, `/reset-password`, `/me`, `/session`, `/profile`, `/change-password`, `/logout`, `/api/v1/favorites/*`.
- **Tours, Categories, Articles, Reviews (`modules/tours/tours.routes.js`):** `/api/v1/tours`, `/api/v1/tours/:id`, `/schedules`, `/itinerary`, `/api/v1/categories`, `/api/v1/articles`, `/api/v1/reviews`.
- **Booking (`modules/booking/booking.routes.js`):** `POST /api/v1/bookings/quote`, `POST /api/v1/bookings`, `GET /api/v1/bookings`, `GET /api/v1/bookings/:id`, `POST /api/v1/bookings/:id/pay`, `POST /api/v1/bookings/:id/cancel`.
- **Voucher (`modules/voucher/voucher.routes.js`):** `GET /api/v1/vouchers`, `POST /api/v1/vouchers/validate`, `GET/POST/PATCH/DELETE /api/v1/admin/vouchers`.
- **Payment (`modules/payment/payment.routes.js`):** `POST /api/v1/webhooks/sepay` (cùng alias `/hooks/sepay-payment`, `POST /`), `POST /api/v1/internal/tunnel-relay-register`.
- **Admin (`modules/admin/admin.routes.js`):** `/api/v1/admin/metrics`, `/audit`, `/tours*`, `/upload-image`, `/schedules*`, `/bookings*`, `/approve-refund`, `/confirm-payment`, `/articles*`, `/sqlserver/status`, `/sqlserver/reconnect`, `/sync-sqlserver`.
- **AI Assistant (`modules/ai/assistant.routes.js`):** `POST /api/v1/assistant/chat`.
