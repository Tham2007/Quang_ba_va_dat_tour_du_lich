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

1. **Xác thực:** Bắt buộc cấu hình `SEPAY_API_KEY`; webhook phải gửi khóa qua header `Authorization` (`Apikey`/`Bearer`) hoặc chữ ký HMAC-SHA256. `SEPAY_ACCOUNT_NUMBER` xác định tài khoản Delta Travel cần đối soát.
2. **Thanh toán vào:** Chỉ giao dịch `transferType=in` đúng tài khoản nhận, đúng mã đơn `BK...` và khớp tổng tiền mới được ghi nhận vào SQL Server.
3. **Hoàn tiền ra:** Admin mở QR từ yêu cầu `REFUND_PENDING`; QR mang nội dung `REFUND RF...`. Chỉ webhook `transferType=out` đúng tài khoản Delta Travel, mã yêu cầu, mã giao dịch SePay và số tiền mới gọi procedure xác nhận hoàn.
4. **Ghi nhận bền vững:** SQL Server lưu riêng ngân hàng/BIN/STK/tên người nhận, mã yêu cầu hoàn duy nhất, giao dịch hoàn, cập nhật `dbo.HOANTIEN`, `dbo.THANHTOAN` và trạng thái đơn; webhook lặp cùng mã giao dịch được xử lý idempotent.

---

## 4. Xác nhận thủ công & Hoàn tiền

- **Admin xác nhận thanh toán tay:** `POST /api/v1/admin/bookings/:booking_id/confirm-payment` (trong `Backend/modules/admin/admin.routes.js`).
- **Khách hàng hủy đơn đã thanh toán (trong 24h):** `POST /api/v1/bookings/:booking_id/cancel`; gửi `refundBank` có `bankBin`, `bankName`, `accountNumber`, `accountName`. Thông tin này là tài khoản nhận hoàn do khách chọn: webhook thanh toán vào của SePay chỉ báo tài khoản Delta Travel nhận tiền, không cung cấp tài khoản người chuyển.
- **Admin tạo QR:** `GET /api/v1/admin/bookings/:booking_id/refund-qr`; QR chuyển tiền tới tài khoản khách và chỉ hiển thị với admin.
- **Xác nhận hoàn:** `POST /api/v1/admin/bookings/:booking_id/approve-refund` không xác nhận giao dịch thủ công. SQL Server chỉ chuyển sang `REFUNDED` sau webhook SePay tiền ra hợp lệ; không cấu hình sự kiện tiền ra thì phải đối soát ngoài hệ thống và không đánh dấu đã hoàn.
