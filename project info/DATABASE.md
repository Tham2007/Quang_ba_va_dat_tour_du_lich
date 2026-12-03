# Tài liệu Database — Delta Travel 2.0

Backend Node.js chỉ sử dụng Microsoft SQL Server làm cơ sở dữ liệu. Backend không khởi tạo SQLite, không đồng bộ dữ liệu sang database cục bộ và không tự chạy migration khi khởi động.

## Các tệp database

- `Backend/database/schema.sql`: migration T-SQL lặp an toàn, tạo/điều chỉnh schema và index nhưng không xóa bảng hoặc dữ liệu.
- `Backend/database/queries.sql`: các view truy vấn tour, lịch khởi hành, đơn đặt và sổ hoàn tiền.
- `Backend/database/programmability.sql`: trigger và stored procedure quản lý ghế, đơn đặt, thanh toán và hoàn tiền.
- `Backend/database/sqlserver.js`: quản lý connection pool và kiểm tra schema SQL Server.
- `Backend/database/sqlserver_repository.js`: các thao tác đọc/ghi dữ liệu nghiệp vụ.
- `Backend/database/sqlserver_sync_service.js`: các thao tác nghiệp vụ có transaction, trigger và audit log; không đồng bộ sang database khác.

## Kết nối và vận hành

Backend dùng một connection pool dùng chung, giới hạn tối đa 5 kết nối và không giữ kết nối tối thiểu khi nhàn rỗi. Connection timeout là 20 giây, request timeout là 30 giây. Kết nối được kiểm tra khi tái sử dụng sau thời gian nhàn rỗi; pool được đóng khi Backend tắt bình thường.

Danh sách tour tải lịch khởi hành và lịch trình trong cùng truy vấn SQL Server thay vì truy vấn riêng cho từng tour. Các thao tác ghi nhiều ảnh hoặc ngày lịch trình được gửi theo lô trong transaction.

## Bảng được quản lý

Schema có 16 bảng theo ERD ban đầu:

1. `dbo.NGUOIDUNG`
2. `dbo.DANHMUC`
3. `dbo.TOUR`
4. `dbo.HINHANH_TOUR`
5. `dbo.LICH_TRINH_DETAIL`
6. `dbo.CHUYENKHOIHANH`
7. `dbo.DATTOUR`
8. `dbo.CHITIET_HANHKHACH`
9. `dbo.THANHTOAN`
10. `dbo.DANHGIA`
11. `dbo.BAIVIET_QUANGBA`
12. `dbo.AUDITLOG`
13. `dbo.TOUR_YEUTHICH`
14. `dbo.LIENHE_TUVAN`
15. `dbo.BANNER_QUANGCAO`
16. `dbo.YEUCAU_HOANTIEN_DOILICH`

Hai bảng bổ sung hỗ trợ chức năng mới:

- `dbo.HOANTIEN`: sổ giao dịch hoàn tiền, liên kết yêu cầu, đơn đặt, thanh toán gốc và người xử lý.
- `dbo.API_PHIENDANGNHAP`: lưu session/cookie và CSRF hash bền vững trong SQL Server khi bảng có sẵn.

Nếu SQL Server chưa có `dbo.API_PHIENDANGNHAP`, Backend dùng session token HMAC ký số hạn 7 ngày; thông tin tài khoản vẫn được đọc từ SQL Server. Nên cấu hình `DELTA_SESSION_SECRET` hoặc `SESSION_SECRET` dài ít nhất 32 ký tự để phiên còn hiệu lực qua lần khởi động lại. Nếu không cấu hình, Backend dùng secret ngẫu nhiên theo tiến trình và các phiên sẽ mất hiệu lực khi tiến trình khởi động lại. Không có bảng session thì đăng xuất chỉ xóa cookie phía trình duyệt; token đã bị sao chép có thể còn hiệu lực đến khi hết hạn.

Voucher hiện tiếp tục được lưu thành bản ghi có cấu trúc trong `dbo.AUDITLOG` (`VOUCHER_DEF`, `VOUCHER_USE`) để tránh tạo thêm nguồn dữ liệu song song.

## Kiểm tra schema và bảo toàn dữ liệu

1. Cấu hình `SQL_SERVER_USER`, `SQL_SERVER_PASS`, `SQL_SERVER_HOST`, `SQL_SERVER_DB` (hoặc các biến `DELTA_MSSQL_*` tương ứng).
2. Khởi động Backend và kiểm tra `/api/v1/health/ready`.
3. Nếu readiness báo thiếu schema, dừng triển khai và kiểm tra database hiện hữu; Backend không tự chạy migration.

Yêu cầu tối ưu Backend giữ nguyên 18 bảng và không thay đổi hay chạy các script SQL. Readiness kiểm tra các bảng, view, trigger và procedure mà ứng dụng cần. Không chạy `schema.sql`, `queries.sql` hoặc `programmability.sql` nếu chưa được chủ dự án duyệt riêng.
