# Tài Liệu Thanh Toán — Delta Travel 2.0

Nghiệp vụ thanh toán được tách thành mô-đun riêng ở cả hai phía:
- **Frontend:** `Frontend/modules/payment/vietqr-service.js` + trang `Frontend/booking.html`
- **Backend:** `Backend/modules/payment/payment.routes.js` + `Backend/modules/booking/booking.routes.js` + `Backend/modules/voucher/`

---

## 1. Cấu hình tài khoản thụ hưởng (`.env`)

- **Ngân hàng:** `MBBank` (`SEPAY_BANK_NAME=MBBank`)
- **Số tài khoản:** `0325536936` (`SEPAY_ACCOUNT_NUMBER=0325536936`)
- **Chủ tài khoản:** `LE VAN AN`
- **Khóa bảo mật Webhook:** `SEPAY_API_KEY` trong `.env`

---

## 2. Luồng đặt tour & tính giá an toàn

1. **Báo giá (`POST /api/v1/bookings/quote`) & Tạo đơn (`POST /api/v1/bookings`)** trong `Backend/modules/booking/booking.routes.js`:
   - Backend tính tổng tiền từ giá gốc trong DB, số lượng khách, mã `voucher_code` (qua `Backend/modules/voucher/voucher.service.js`) và thuế VAT 10%.
   - Mọi giá trị `discount_amount` / `total_price` giả mạo từ Frontend đều bị bỏ qua.
   - Đơn tạo mới có trạng thái `PENDING_PAYMENT`, mã tham chiếu `BK...` và giữ chỗ 15 phút.
2. **Hiển thị VietQR (`Frontend/modules/payment/vietqr-service.js`):**
   - Sinh nội dung chuyển khoản chuẩn NAPAS 247 chứa mã đơn `BK...` (ví dụ `KH309675 BK6279159976`).

---

## 3. Tự động đối soát qua SePay Webhook (`Backend/modules/payment/payment.routes.js`)

Hàm `handleSepayWebhook` lắng nghe tại `POST /api/v1/webhooks/sepay` (và các alias `/hooks/sepay-payment`, `/api/sepay`, `/webhooks/sepay`, `/webhook`, `POST /`):

1. **Xác thực:** Kiểm tra header `Authorization` (`Apikey` / `Bearer`), `X-API-Key`, chữ ký HMAC-SHA256 (`X-Sepay-Signature`) hoặc khớp đúng số tài khoản `0325536936`.
2. **Lọc giao dịch:** Bỏ qua giao dịch tiền ra (`transferType === "out"`).
3. **Bóc tách mã đơn:** Tìm mã `BK...` bằng Regex `\b(BK\d{6,14})\b` hoặc đối soát 30 đơn `PENDING_PAYMENT` gần nhất.
4. **Local Tunnel Relay:** Nếu chạy local thông qua `Backend/modules/tunnel/tunnel.service.js` và đã đăng ký `POST /api/v1/internal/tunnel-relay-register`, Render tự động chuyển tiếp webhook về máy local.
5. **Cập nhật & Đồng bộ:** Chuyển đơn sang `PAID` trên SQLite, ghi giao dịch vào `dbo.THANHTOAN` & `dbo.DATTOUR` trên SQL Server, ghi `audit_events` và gửi email xác nhận qua `Backend/utils/mailer.js`.

---

## 4. Xác nhận thủ công & Hoàn tiền

- **Admin xác nhận thanh toán tay:** `POST /api/v1/admin/bookings/:booking_id/confirm-payment` (trong `Backend/modules/admin/admin.routes.js`).
- **Khách hàng hủy đơn (trong 24h):** `POST /api/v1/bookings/:booking_id/cancel` (hoàn chỗ trống & hoàn lượt voucher; đơn đã thanh toán chuyển sang `REFUND_PENDING`).
- **Admin duyệt hoàn tiền:** `POST /api/v1/admin/bookings/:booking_id/approve-refund` (chuyển sang `REFUNDED`, hoàn chỗ & đồng bộ SQL Server).
