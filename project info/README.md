# Delta Travel 2.0 — Tổng Quan Hệ Thống (Project Info)

Dự án **Delta Travel** được tách rõ thành 2 phần **Frontend/** và **Backend/**, bên trong mỗi phần đều tổ chức theo từng **mô-đun nghiệp vụ nhỏ** (thanh toán, đặt tour, lịch khởi hành/quản trị, xác thực, voucher, trợ lý AI, cơ sở dữ liệu).

## 1. Cấu trúc thư mục tổng thể

```text
.
├── Frontend/                  # Giao diện người dùng & các mô-đun JS nghiệp vụ
│   ├── index.html, booking.html, my-bookings.html, admin.html
│   ├── assets/                # CSS & hình ảnh
│   └── modules/               # auth/, booking/, payment/, admin/, ai/, core/
├── Backend/                   # Máy chủ Node.js Express chia theo mô-đun
│   ├── server.js              # Entry point (nạp middleware & gắn các mô-đun)
│   ├── config/env.js          # Cấu hình môi trường & SQL Server
│   ├── database/              # SQL Server schema, views, procedures, repository, connection pool
│   ├── middleware/auth.js     # Xác thực session, CSRF, RBAC
│   ├── utils/                 # crypto.js, formatters.js, mailer.js
│   ├── modules/               # auth/, tours/, booking/, voucher/, payment/, admin/, ai/, tunnel/
│   └── tests/                 # test_node_server.js
├── 3D Image data/             # Khung ảnh 3D Hero Banner
├── project info/              # Tài liệu kỹ thuật hệ thống
├── .env, package.json, render.yaml
```

## 2. Danh mục tài liệu trong `project info/`

| Tài liệu | Nội dung chính |
| :--- | :--- |
| [FE.md](./FE.md) | Chi tiết `Frontend/`, các trang HTML và từng mô-đun trong `Frontend/modules/`. |
| [BE.md](./BE.md) | Chi tiết `Backend/`, các mô-đun API trong `Backend/modules/` và danh sách endpoint. |
| [DATABASE.md](./DATABASE.md) | Backend Node.js dùng duy nhất SQL Server; 16 bảng ERD và các bảng hoàn tiền/session bổ sung. |
| [THANH_TOAN.md](./THANH_TOAN.md) | Mô-đun thanh toán VietQR MBBank & SePay Webhook (`payment.routes.js` + `vietqr-service.js`). |

## 3. Lệnh khởi chạy & kiểm thử

```bash
npm install
npm start        # Chạy server tại http://localhost:8000 (Backend/server.js)
npm run dev      # Chạy watch mode (node --watch Backend/server.js)
npm test         # Chạy bộ test tích hợp (Backend/tests/test_node_server.js)
```
