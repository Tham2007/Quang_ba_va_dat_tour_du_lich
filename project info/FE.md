# Tài Liệu Frontend (FE) — Delta Travel 2.0

Giao diện người dùng và cổng quản trị nằm trong thư mục `Frontend/`, tổ chức mã nguồn JavaScript thành các mô-đun nghiệp vụ độc lập trong `Frontend/modules/`.

## 1. Các trang HTML chính

| Tệp tin | Đường dẫn truy cập | Chức năng chính |
| :--- | :--- | :--- |
| `Frontend/index.html` | `/` | Trang chủ quảng bá tour: Hero 3D, lọc vùng miền, lưới tour, modal lịch trình, wishlist, AI Concierge. |
| `Frontend/booking.html` | `/booking.html` | Đặt tour: chọn lịch khởi hành, số lượng khách, áp dụng Voucher, VietQR MBBank & trạng thái thanh toán. |
| `Frontend/my-bookings.html` | `/my-bookings.html` | Quản lý đơn của khách hàng: xem chi tiết, tải/in Vé điện tử (E-Ticket), hủy đơn & hoàn tiền. |
| `Frontend/admin.html` | `/admin.html` hoặc `/admin` | Cổng quản trị Admin: Dashboard, Tour, Lịch khởi hành, Đơn đặt tour, Thanh toán/Hoàn tiền, Voucher, Bài viết, Audit Log. |

---

## 2. Cấu trúc các Mô-đun Frontend (`Frontend/modules/`)

| Mô-đun | Tệp tin | Vai trò nghiệp vụ |
| :--- | :--- | :--- |
| **Xác thực (`auth/`)** | `Frontend/modules/auth/auth.js` | Đăng nhập, đăng ký, khôi phục mật khẩu, hồ sơ cá nhân và kiểm tra quyền Admin/Customer. |
| **Đặt tour (`booking/`)** | `Frontend/modules/booking/main.js` | Logic trang chủ, lọc tour, modal lịch trình & quy trình đặt tour. |
| **Đặt tour (`booking/`)** | `Frontend/modules/booking/ticket-invoice-service.js` | Tạo và xuất Vé điện tử (E-Ticket) / Hóa đơn PDF. |
| **Thanh toán (`payment/`)** | `Frontend/modules/payment/vietqr-service.js` | Sinh nội dung chuyển khoản chuẩn NAPAS 247 & mã VietQR MBBank (`0325536936`). |
| **Quản trị & Lịch (`admin/`)** | `Frontend/modules/admin/admin.js` | Quản lý lịch khởi hành, CRUD tour, duyệt thanh toán/hoàn tiền, voucher, bài viết & đồng bộ SQL Server. |
| **Trợ lý AI (`ai/`)** | `Frontend/modules/ai/chatbot.js` | Khung chat AI Delta Concierge kết nối `POST /api/v1/assistant/chat`. |
| **Hạ tầng chung (`core/`)** | `api.js`, `live-api-bridge.js`, `data.js`, `app-dialogs.js`, `i18n.js`, `custom-dropdowns.js`, `google-motion.js`, `hero-3d.js` | REST API Client, đồng bộ dữ liệu real-time với Backend, seed model, hộp thoại UI, đa ngôn ngữ VI/EN và hiệu ứng 3D Hero. |

---

## 3. Tài nguyên tĩnh (`Frontend/assets/`)

- `Frontend/assets/css/`: `base.css`, `header.css`, `hero-search.css`, `tour-cards.css`, `sections.css`, `itinerary.css`, `checkout.css`, `auth.css`, `chatbot.css`, `admin.css`, `responsive.css`.
- `Frontend/assets/images/`: Hình ảnh tour mặc định và thư mục `uploads/` chứa ảnh do Admin tải lên.
