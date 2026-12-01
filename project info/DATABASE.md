# Tài Liệu Database — Delta Travel 2.0

Tầng dữ liệu nằm trong `Backend/database/`, sử dụng kiến trúc **Dual-Database (SQLite cục bộ + Microsoft SQL Server trực tuyến)**.

---

## 1. Các tệp tin trong `Backend/database/`

- `Backend/database/sqlite.js` — Khởi tạo **11 bảng SQLite** tại `Backend/database/delta_dev.db` và seed dữ liệu khởi tạo (`initDatabase()`).
- `Backend/database/sqlserver.js` — Quản lý connection pool tới Microsoft SQL Server, khởi tạo schema Voucher trên `dbo.AUDITLOG`, fallback sync.
- `Backend/database/sqlserver_sync_service.js` — Dịch vụ đồng bộ hai chiều giữa SQLite và **12 bảng chuẩn T-SQL** trên SQL Server (`sql8020.site4now.net:1433 / db_ad0b71_dattour`).

---

## 2. 11 Bảng SQLite (`Backend/database/delta_dev.db`)

| STT | Tên bảng | Vai trò |
| :---: | :--- | :--- |
| 1 | `users` | Tài khoản khách hàng & quản trị viên (tự động đồng bộ từ `dbo.NGUOIDUNG`). |
| 2 | `sessions` | Phiên đăng nhập Cookie Session (`token_hash`, `csrf_hash`, `expires_at`). |
| 3 | `tours` | Danh mục tour du lịch (`id`, `slug`, `title`, `region`, `price`, `active`). |
| 4 | `tour_cost_items` | Chi tiết hạng mục chi phí gốc của tour. |
| 5 | `itinerary_items` | Lịch trình từng ngày của tour. |
| 6 | `schedules` | Chuyến khởi hành (`tour_id`, `departure_at`, `total_seats`, `reserved_seats`). |
| 7 | `bookings` | Đơn đặt tour (`reference`, `user_id`, `schedule_id`, `total_price`, `status`, `payment_evidence`). |
| 8 | `vouchers` | Mã giảm giá khi chạy chế độ SQLite độc lập. |
| 9 | `voucher_redemptions` | Lịch sử áp dụng voucher theo đơn hàng. |
| 10 | `favorites` | Tour yêu thích của người dùng. |
| 11 | `audit_events` | Nhật ký kiểm toán hệ thống. |

---

## 3. 12 Bảng Microsoft SQL Server (`dbo.*`)

| STT | Bảng SQL Server | Ánh xạ nghiệp vụ |
| :---: | :--- | :--- |
| 1 | `dbo.NGUOIDUNG` | Người dùng (đồng bộ hai chiều với SQLite `users` khi đăng ký, đăng nhập, đổi/đặt lại mật khẩu). |
| 2 | `dbo.DANHMUC` | Danh mục tour. |
| 3 | `dbo.TOUR` | Thông tin chính của tour. |
| 4 | `dbo.HINHANH_TOUR` | Thư viện hình ảnh tour. |
| 5 | `dbo.LICH_TRINH_DETAIL` | Chi tiết lịch trình từng ngày. |
| 6 | `dbo.CHUYENKHOIHANH` | Lịch khởi hành & số chỗ còn lại. |
| 7 | `dbo.DATTOUR` | Đơn đặt tour chính thức. |
| 8 | `dbo.CHITIET_HANHKHACH` | Danh sách hành khách đi kèm. |
| 9 | `dbo.THANHTOAN` | Lịch sử giao dịch thanh toán (SePay MBBank / Admin duyệt). |
| 10 | `dbo.DANHGIA` | Đánh giá & nhận xét của khách hàng. |
| 11 | `dbo.BAIVIET_QUANGBA` | Bài viết cẩm nang / quảng bá du lịch. |
| 12 | `dbo.AUDITLOG` | Nhật ký kiểm toán & lưu trữ cấu hình/lượt sử dụng Voucher (`VOUCHER_DEF`, `VOUCHER_USE`). |
