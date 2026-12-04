/*
  Delta Travel SQL Server business rules.
  Safe to rerun: CREATE OR ALTER updates existing procedures and triggers in place.
*/
SET ANSI_NULLS ON;
SET QUOTED_IDENTIFIER ON;
GO

CREATE OR ALTER TRIGGER dbo.TRG_DATTOUR_CheckAndLockSeats
ON dbo.DATTOUR
AFTER INSERT
AS
BEGIN
    SET NOCOUNT ON;
    IF NOT EXISTS (SELECT 1 FROM inserted WHERE TrangThaiDat <> N'Đã hủy') RETURN;

    DECLARE @Changed TABLE (MaChuyen INT PRIMARY KEY);
    DECLARE @Expected INT;
    SELECT @Expected = COUNT(*) FROM (
        SELECT DISTINCT MaChuyen FROM inserted WHERE TrangThaiDat <> N'Đã hủy'
    ) AS requested;

    ;WITH RequestedSeats AS (
        SELECT MaChuyen, SUM(SoLuongKhach) AS SoLuongKhach
        FROM inserted
        WHERE TrangThaiDat <> N'Đã hủy'
        GROUP BY MaChuyen
    )
    UPDATE c WITH (UPDLOCK, HOLDLOCK)
    SET
        SoChoDaDat = c.SoChoDaDat + r.SoLuongKhach,
        TrangThaiChuyen = CASE
            WHEN c.SoChoDaDat + r.SoLuongKhach >= c.SoChoToiDa THEN N'Hết chỗ'
            ELSE c.TrangThaiChuyen
        END
    OUTPUT inserted.MaChuyen INTO @Changed(MaChuyen)
    FROM dbo.CHUYENKHOIHANH AS c
    JOIN RequestedSeats AS r ON r.MaChuyen = c.MaChuyen
    WHERE c.TrangThaiChuyen = N'Mở bán'
      AND c.SoChoToiDa - c.SoChoDaDat >= r.SoLuongKhach;

    IF (SELECT COUNT(*) FROM @Changed) <> @Expected
        THROW 51001, N'Chuyến khởi hành đã đóng hoặc không còn đủ chỗ.', 1;

    INSERT INTO dbo.AUDITLOG (MaNguoiThucHien, HanhDong, DuLieuCu, DuLieuMoi)
    SELECT
        i.MaKhachHang,
        N'DAT_TOUR_THANH_CONG',
        NULL,
        CONCAT(N'Mã đơn: ', i.MaDatTour, N'; Chuyến: ', i.MaChuyen,
               N'; Số khách: ', i.SoLuongKhach, N'; Tổng tiền: ', i.TongTien)
    FROM inserted AS i
    WHERE i.TrangThaiDat <> N'Đã hủy';
END;
GO

CREATE OR ALTER TRIGGER dbo.TRG_DATTOUR_HandleCancellation
ON dbo.DATTOUR
AFTER UPDATE
AS
BEGIN
    SET NOCOUNT ON;
    IF NOT UPDATE(TrangThaiDat) RETURN;

    ;WITH ReleasedSeats AS (
        SELECT i.MaChuyen, SUM(i.SoLuongKhach) AS SoLuongKhach
        FROM inserted AS i
        JOIN deleted AS d ON d.MaDatTour = i.MaDatTour
        WHERE i.TrangThaiDat = N'Đã hủy'
          AND d.TrangThaiDat <> N'Đã hủy'
        GROUP BY i.MaChuyen
    )
    UPDATE c
    SET
        SoChoDaDat = CASE WHEN c.SoChoDaDat >= r.SoLuongKhach
                          THEN c.SoChoDaDat - r.SoLuongKhach ELSE 0 END,
        TrangThaiChuyen = CASE WHEN c.TrangThaiChuyen = N'Hết chỗ'
                               THEN N'Mở bán' ELSE c.TrangThaiChuyen END
    FROM dbo.CHUYENKHOIHANH AS c
    JOIN ReleasedSeats AS r ON r.MaChuyen = c.MaChuyen;

    INSERT INTO dbo.AUDITLOG (MaNguoiThucHien, HanhDong, DuLieuCu, DuLieuMoi)
    SELECT
        i.MaKhachHang,
        N'HUY_DON_DAT_TOUR',
        CONCAT(N'Trạng thái cũ: ', d.TrangThaiDat),
        CONCAT(N'Mã đơn: ', i.MaDatTour, N'; Hoàn chỗ: ', i.SoLuongKhach)
    FROM inserted AS i
    JOIN deleted AS d ON d.MaDatTour = i.MaDatTour
    WHERE i.TrangThaiDat = N'Đã hủy'
      AND d.TrangThaiDat <> N'Đã hủy';
END;
GO

CREATE OR ALTER TRIGGER dbo.TRG_DANHGIA_CheckCompletedTour
ON dbo.DANHGIA
AFTER INSERT, UPDATE
AS
BEGIN
    SET NOCOUNT ON;
    IF EXISTS (
        SELECT 1
        FROM inserted AS r
        JOIN dbo.DATTOUR AS b ON b.MaDatTour = r.MaDatTour
        WHERE b.TrangThaiDat <> N'Đã hoàn thành'
           OR r.SoSao NOT BETWEEN 1 AND 5
    )
        THROW 51002, N'Chỉ đơn đã hoàn thành mới được đánh giá; số sao phải từ 1 đến 5.', 1;
END;
GO

CREATE OR ALTER PROCEDURE dbo.sp_TaoDonDatTour
    @MaKhachHang INT,
    @MaChuyen INT,
    @SoLuongKhach INT,
    @HoTenTruongDoan NVARCHAR(100),
    @SoDienThoai VARCHAR(20),
    @Email VARCHAR(254) = NULL,
    @BookingId NVARCHAR(36) = NULL,
    @Reference VARCHAR(30) = NULL,
    @IdempotencyKey NVARCHAR(100) = NULL,
    @PayloadFingerprint VARCHAR(64) = NULL,
    @SoNguoiLon INT = 1,
    @TreEm INT = 0,
    @EmBe INT = 0,
    @GhiChu NVARCHAR(500) = NULL,
    @MaDatTourMoi INT OUTPUT
AS
BEGIN
    SET NOCOUNT ON;
    SET XACT_ABORT ON;
    IF @SoLuongKhach <= 0 THROW 51010, N'Số lượng khách phải lớn hơn 0.', 1;
    IF @SoNguoiLon < 0 OR @TreEm < 0 OR @EmBe < 0
        THROW 51011, N'Số lượng từng nhóm khách không hợp lệ.', 1;
    IF @SoLuongKhach <> @SoNguoiLon + @TreEm + @EmBe
        THROW 51015, N'Tổng số chỗ phải bằng tổng người lớn, trẻ em và em bé.', 1;

    BEGIN TRANSACTION;
    BEGIN TRY
        IF NOT EXISTS (
            SELECT 1 FROM dbo.NGUOIDUNG WITH (UPDLOCK, HOLDLOCK)
            WHERE MaNguoiDung = @MaKhachHang AND TrangThai = 1
        )
            THROW 51012, N'Tài khoản không tồn tại hoặc đã bị khóa.', 1;

        IF @IdempotencyKey IS NOT NULL
        BEGIN
            SELECT @MaDatTourMoi = MaDatTour
            FROM dbo.DATTOUR WITH (UPDLOCK, HOLDLOCK)
            WHERE MaKhachHang = @MaKhachHang AND IdempotencyKey = @IdempotencyKey;

            IF @MaDatTourMoi IS NOT NULL
            BEGIN
                IF EXISTS (
                    SELECT 1 FROM dbo.DATTOUR
                    WHERE MaDatTour = @MaDatTourMoi
                      AND ISNULL(PayloadFingerprint, '') <> ISNULL(@PayloadFingerprint, '')
                )
                    THROW 51013, N'Idempotency-Key đã được dùng với nội dung khác.', 1;
                COMMIT TRANSACTION;
                SELECT MaDatTour, BookingId, Reference, TongTien
                FROM dbo.DATTOUR WHERE MaDatTour = @MaDatTourMoi;
                RETURN 0;
            END;
        END;

        DECLARE @Gia DECIMAL(18,2), @TongTien DECIMAL(18,2);
        SELECT @Gia = GiaThucTe
        FROM dbo.CHUYENKHOIHANH WITH (UPDLOCK, HOLDLOCK)
        WHERE MaChuyen = @MaChuyen AND TrangThaiChuyen = N'Mở bán'
          AND SoChoToiDa - SoChoDaDat >= @SoLuongKhach;
        IF @Gia IS NULL THROW 51014, N'Chuyến không tồn tại, đã đóng hoặc không đủ chỗ.', 1;
        SET @TongTien = @Gia * @SoLuongKhach;

        INSERT INTO dbo.DATTOUR (
            MaKhachHang, MaChuyen, SoLuongKhach, TongTien,
            TrangThaiDat, TrangThaiThanhToan, BookingId, Reference,
            IdempotencyKey, PayloadFingerprint, TourTitleSnapshot,
            CustomerName, CustomerPhone, CustomerEmail, Note,
            Adults, Children, Infants, SubtotalPrice, ExpiresAt
        )
        SELECT
            @MaKhachHang, @MaChuyen, @SoLuongKhach, @TongTien,
            N'Chờ xác nhận', N'Chưa thanh toán', @BookingId, @Reference,
            @IdempotencyKey, @PayloadFingerprint, t.TenTour,
            @HoTenTruongDoan, @SoDienThoai, @Email, @GhiChu,
            @SoNguoiLon, @TreEm, @EmBe, @TongTien, DATEADD(MINUTE, 15, SYSUTCDATETIME())
        FROM dbo.CHUYENKHOIHANH AS c
        JOIN dbo.TOUR AS t ON t.MaTour = c.MaTour
        WHERE c.MaChuyen = @MaChuyen;

        SET @MaDatTourMoi = CONVERT(INT, SCOPE_IDENTITY());
        INSERT INTO dbo.CHITIET_HANHKHACH (MaDatTour, HoTen, SoDienThoai)
        VALUES (@MaDatTourMoi, @HoTenTruongDoan, @SoDienThoai);

        COMMIT TRANSACTION;
        SELECT MaDatTour, BookingId, Reference, TongTien
        FROM dbo.DATTOUR WHERE MaDatTour = @MaDatTourMoi;
    END TRY
    BEGIN CATCH
        IF XACT_STATE() <> 0 ROLLBACK TRANSACTION;
        THROW;
    END CATCH;
END;
GO

CREATE OR ALTER PROCEDURE dbo.sp_XacNhanThanhToanDonTour
    @MaDatTour INT,
    @PhuongThuc NVARCHAR(50),
    @SoTien DECIMAL(18,2),
    @MaGiaoDich VARCHAR(100),
    @MaAdmin INT = NULL
AS
BEGIN
    SET NOCOUNT ON;
    SET XACT_ABORT ON;
    IF @SoTien <= 0 THROW 51020, N'Số tiền thanh toán phải lớn hơn 0.', 1;
    IF NULLIF(LTRIM(RTRIM(@MaGiaoDich)), '') IS NULL
        THROW 51024, N'Mã giao dịch thanh toán không hợp lệ.', 1;

    BEGIN TRANSACTION;
    BEGIN TRY
        DECLARE @PaymentLockResult INT, @PaymentLockResource NVARCHAR(255);
        SET @PaymentLockResource = CONCAT(N'DeltaTravel:Payment:', @MaGiaoDich);
        EXEC @PaymentLockResult = sys.sp_getapplock
            @Resource = @PaymentLockResource,
            @LockMode = N'Exclusive',
            @LockOwner = N'Transaction',
            @LockTimeout = 15000;
        IF @PaymentLockResult < 0
            THROW 51025, N'Không thể khóa mã giao dịch để xử lý thanh toán.', 1;

        DECLARE @TongTien DECIMAL(18,2), @TrangThai NVARCHAR(50),
                @TrangThaiThanhToan NVARCHAR(50), @ExpiresAt DATETIME2(0);
        SELECT @TongTien = TongTien, @TrangThai = TrangThaiDat,
               @TrangThaiThanhToan = TrangThaiThanhToan, @ExpiresAt = ExpiresAt
        FROM dbo.DATTOUR WITH (UPDLOCK, HOLDLOCK)
        WHERE MaDatTour = @MaDatTour;
        IF @TongTien IS NULL THROW 51021, N'Không tìm thấy đơn đặt tour.', 1;
        IF @TrangThai = N'Đã hủy' THROW 51022, N'Không thể thu tiền cho đơn đã hủy.', 1;
        IF ISNULL(@TrangThaiThanhToan, N'') <> N'Đã thanh toán'
           AND @ExpiresAt IS NOT NULL AND @ExpiresAt <= SYSUTCDATETIME()
            THROW 51028, N'Đơn đặt tour đã hết thời hạn thanh toán 15 phút.', 1;
        IF @SoTien <> @TongTien THROW 51023, N'Số tiền nhận không khớp tổng tiền đơn.', 1;

        IF EXISTS (
            SELECT 1 FROM dbo.THANHTOAN WITH (UPDLOCK, HOLDLOCK)
            WHERE MaGiaoDich = @MaGiaoDich
              AND LoaiGiaoDich = N'THANH_TOAN'
              AND TrangThai = N'Thành công'
              AND MaDatTour <> @MaDatTour
        )
            THROW 51026, N'Mã giao dịch này đã được gắn với một đơn đặt tour khác.', 1;

        IF EXISTS (
            SELECT 1 FROM dbo.THANHTOAN WITH (UPDLOCK, HOLDLOCK)
            WHERE MaGiaoDich = @MaGiaoDich
              AND MaDatTour = @MaDatTour
              AND LoaiGiaoDich = N'THANH_TOAN'
              AND TrangThai = N'Thành công'
              AND SoTien <> @SoTien
        )
            THROW 51027, N'Số tiền giao dịch hiện có không khớp đơn đặt tour.', 1;

        IF NOT EXISTS (
            SELECT 1 FROM dbo.THANHTOAN WITH (UPDLOCK, HOLDLOCK)
            WHERE MaGiaoDich = @MaGiaoDich
              AND MaDatTour = @MaDatTour
              AND LoaiGiaoDich = N'THANH_TOAN'
              AND TrangThai = N'Thành công'
        )
            INSERT INTO dbo.THANHTOAN (MaDatTour, LoaiGiaoDich, PhuongThuc, SoTien, MaGiaoDich, TrangThai)
            VALUES (@MaDatTour, N'THANH_TOAN', @PhuongThuc, @SoTien, @MaGiaoDich, N'Thành công');

        UPDATE dbo.DATTOUR
        SET TrangThaiThanhToan = N'Đã thanh toán',
            TrangThaiDat = CASE WHEN TrangThaiDat = N'Chờ xác nhận' THEN N'Đã xác nhận' ELSE TrangThaiDat END,
            PaymentEvidence = @MaGiaoDich,
            PaymentConfirmedAt = COALESCE(PaymentConfirmedAt, SYSUTCDATETIME()),
            UpdatedAt = SYSUTCDATETIME()
        WHERE MaDatTour = @MaDatTour;

        INSERT INTO dbo.AUDITLOG (MaNguoiThucHien, HanhDong, DuLieuMoi)
        VALUES (@MaAdmin, N'XAC_NHAN_THANH_TOAN',
                CONCAT(N'Mã đơn: ', @MaDatTour, N'; Số tiền: ', @SoTien, N'; Mã GD: ', @MaGiaoDich));
        COMMIT TRANSACTION;
    END TRY
    BEGIN CATCH
        IF XACT_STATE() <> 0 ROLLBACK TRANSACTION;
        THROW;
    END CATCH;
END;
GO

CREATE OR ALTER PROCEDURE dbo.sp_HuyDonDatTour
    @MaDatTour INT,
    @MaNguoiYeuCau INT = NULL,
    @LyDoHuy NVARCHAR(1000) = NULL
AS
BEGIN
    SET NOCOUNT ON;
    SET XACT_ABORT ON;
    BEGIN TRANSACTION;
    BEGIN TRY
        IF NOT EXISTS (SELECT 1 FROM dbo.DATTOUR WITH (UPDLOCK, HOLDLOCK) WHERE MaDatTour = @MaDatTour)
            THROW 51030, N'Không tìm thấy đơn đặt tour.', 1;
        IF EXISTS (SELECT 1 FROM dbo.DATTOUR WHERE MaDatTour = @MaDatTour AND TrangThaiDat = N'Đã hủy')
        BEGIN
            COMMIT TRANSACTION;
            RETURN 0;
        END;

        UPDATE dbo.DATTOUR
        SET TrangThaiDat = N'Đã hủy',
            CancellationReason = @LyDoHuy,
            UpdatedAt = SYSUTCDATETIME()
        WHERE MaDatTour = @MaDatTour;
        INSERT INTO dbo.AUDITLOG (MaNguoiThucHien, HanhDong, DuLieuMoi)
        VALUES (@MaNguoiYeuCau, N'LY_DO_HUY_TOUR', CONCAT(N'Mã đơn: ', @MaDatTour, N'; Lý do: ', @LyDoHuy));
        COMMIT TRANSACTION;
    END TRY
    BEGIN CATCH
        IF XACT_STATE() <> 0 ROLLBACK TRANSACTION;
        THROW;
    END CATCH;
END;
GO

CREATE OR ALTER PROCEDURE dbo.sp_ExpireUnpaidBookings
    @MaDatTour INT = NULL
AS
BEGIN
    SET NOCOUNT ON;
    SET XACT_ABORT ON;
    BEGIN TRANSACTION;
    BEGIN TRY
        DECLARE @LockResult INT;
        EXEC @LockResult = sys.sp_getapplock
            @Resource = N'DeltaTravel:ExpireUnpaidBookings',
            @LockMode = N'Exclusive',
            @LockOwner = N'Transaction',
            @LockTimeout = 15000;
        IF @LockResult < 0
            THROW 51029, N'Không thể khóa tiến trình xử lý đơn hết hạn.', 1;

        DECLARE @Expired TABLE (
            MaDatTour INT NOT NULL,
            Reference VARCHAR(30) NULL,
            MaKhachHang INT NOT NULL
        );

        ;WITH Expired AS (
            SELECT TOP (200) MaDatTour
            FROM dbo.DATTOUR WITH (UPDLOCK, ROWLOCK)
            WHERE TrangThaiDat IN (N'Chờ xác nhận', N'Đã xác nhận')
              AND ISNULL(TrangThaiThanhToan, N'') <> N'Đã thanh toán'
              AND ExpiresAt IS NOT NULL
              AND ExpiresAt <= SYSUTCDATETIME()
              AND (@MaDatTour IS NULL OR MaDatTour = @MaDatTour)
            ORDER BY ExpiresAt, MaDatTour
        )
        UPDATE booking
        SET TrangThaiDat = N'Đã hủy',
            CancellationReason = N'PAYMENT_EXPIRED: quá thời hạn thanh toán 15 phút',
            UpdatedAt = SYSUTCDATETIME()
        OUTPUT inserted.MaDatTour, inserted.Reference, inserted.MaKhachHang
            INTO @Expired (MaDatTour, Reference, MaKhachHang)
        FROM dbo.DATTOUR AS booking
        JOIN Expired ON Expired.MaDatTour = booking.MaDatTour;

        INSERT INTO dbo.AUDITLOG (MaNguoiThucHien, HanhDong, DuLieuMoi)
        SELECT MaKhachHang, N'DON_TOUR_HET_HAN_THANH_TOAN',
               CONCAT(N'Mã đơn: ', MaDatTour, N'; Tham chiếu: ', ISNULL(Reference, ''),
                      N'; Hủy tự động sau 15 phút chưa thanh toán.')
        FROM @Expired;

        COMMIT TRANSACTION;
        SELECT COUNT(*) AS ExpiredCount FROM @Expired;
    END TRY
    BEGIN CATCH
        IF XACT_STATE() <> 0 ROLLBACK TRANSACTION;
        THROW;
    END CATCH;
END;
GO

CREATE OR ALTER PROCEDURE dbo.sp_TaoYeuCauHoanTien
    @MaDatTour INT,
    @MaNguoiDung INT,
    @LyDo NVARCHAR(1000),
    @SoTienYeuCauHoan DECIMAL(18,2) = NULL,
    @ThongTinNganHang NVARCHAR(500) = NULL,
    @BankBin VARCHAR(6) = NULL,
    @BankName NVARCHAR(100) = NULL,
    @AccountNumber VARCHAR(19) = NULL,
    @AccountName NVARCHAR(70) = NULL,
    @RefundReference VARCHAR(30) = NULL,
    @MaYeuCauMoi BIGINT OUTPUT
AS
BEGIN
    SET NOCOUNT ON;
    SET XACT_ABORT ON;
    BEGIN TRANSACTION;
    BEGIN TRY
        DECLARE @DaThanhToan DECIMAL(18,2), @TrangThaiThanhToan NVARCHAR(50);
        SELECT @DaThanhToan = TongTien, @TrangThaiThanhToan = TrangThaiThanhToan
        FROM dbo.DATTOUR WITH (UPDLOCK, HOLDLOCK)
        WHERE MaDatTour = @MaDatTour AND MaKhachHang = @MaNguoiDung;
        IF @DaThanhToan IS NULL THROW 51040, N'Không tìm thấy đơn thuộc tài khoản này.', 1;
        IF @TrangThaiThanhToan <> N'Đã thanh toán'
            THROW 51041, N'Chỉ đơn đã thanh toán mới đủ điều kiện yêu cầu hoàn tiền.', 1;

        IF @SoTienYeuCauHoan IS NULL SET @SoTienYeuCauHoan = @DaThanhToan;
        IF @SoTienYeuCauHoan <= 0 OR @SoTienYeuCauHoan > @DaThanhToan
            THROW 51042, N'Số tiền yêu cầu hoàn không hợp lệ.', 1;
        IF @BankBin IS NULL OR LEN(@BankBin) <> 6 OR @BankBin LIKE '%[^0-9]%'
           OR NULLIF(LTRIM(RTRIM(@BankName)), N'') IS NULL
           OR @AccountNumber IS NULL OR LEN(@AccountNumber) < 4 OR LEN(@AccountNumber) > 19
           OR @AccountNumber LIKE '%[^A-Za-z0-9]%'
           OR NULLIF(LTRIM(RTRIM(@AccountName)), N'') IS NULL
           OR NULLIF(LTRIM(RTRIM(@RefundReference)), '') IS NULL
            THROW 51044, N'Thông tin tài khoản nhận hoàn tiền không hợp lệ.', 1;
        IF EXISTS (
            SELECT 1 FROM dbo.YEUCAU_HOANTIEN_DOILICH WITH (UPDLOCK, HOLDLOCK)
            WHERE MaDatTour = @MaDatTour AND TrangThai = N'CHO_DUYET'
        )
            THROW 51043, N'Đơn đã có yêu cầu đang chờ xử lý.', 1;

        INSERT INTO dbo.YEUCAU_HOANTIEN_DOILICH
            (MaDatTour, MaNguoiDung, LoaiYeuCau, LyDo, SoTienYeuCauHoan, ThongTinNganHang,
             BankBin, BankName, AccountNumber, AccountName, RefundReference)
        VALUES
            (@MaDatTour, @MaNguoiDung, N'HOAN_TIEN', @LyDo, @SoTienYeuCauHoan, @ThongTinNganHang,
             @BankBin, @BankName, @AccountNumber, @AccountName, @RefundReference);
        SET @MaYeuCauMoi = CONVERT(BIGINT, SCOPE_IDENTITY());

        UPDATE dbo.DATTOUR
        SET TrangThaiDat = N'Đã hủy',
            CancellationReason = @LyDo,
            UpdatedAt = SYSUTCDATETIME()
        WHERE MaDatTour = @MaDatTour;
        COMMIT TRANSACTION;
        SELECT @MaYeuCauMoi AS MaYeuCau;
    END TRY
    BEGIN CATCH
        IF XACT_STATE() <> 0 ROLLBACK TRANSACTION;
        THROW;
    END CATCH;
END;
GO

CREATE OR ALTER PROCEDURE dbo.sp_DuyetHoanTien
    @MaYeuCau BIGINT,
    @MaNguoiXuLy INT,
    @MaGiaoDichHoan VARCHAR(100),
    @PhuongThuc NVARCHAR(50) = N'Chuyển khoản ngân hàng',
    @GhiChu NVARCHAR(1000) = NULL,
    @SoTienHoan DECIMAL(18,2) = NULL
AS
BEGIN
    SET NOCOUNT ON;
    SET XACT_ABORT ON;
    BEGIN TRANSACTION;
    BEGIN TRY
        DECLARE @MaDatTour INT, @Requested DECIMAL(18,2), @Status NVARCHAR(30);
        SELECT @MaDatTour = MaDatTour, @Requested = SoTienYeuCauHoan, @Status = TrangThai
        FROM dbo.YEUCAU_HOANTIEN_DOILICH WITH (UPDLOCK, HOLDLOCK)
        WHERE MaYeuCau = @MaYeuCau AND LoaiYeuCau = N'HOAN_TIEN';
        IF @MaDatTour IS NULL THROW 51050, N'Không tìm thấy yêu cầu hoàn tiền.', 1;
        IF @Status <> N'CHO_DUYET' THROW 51051, N'Yêu cầu không còn ở trạng thái chờ duyệt.', 1;
        IF EXISTS (SELECT 1 FROM dbo.HOANTIEN WITH (UPDLOCK, HOLDLOCK) WHERE MaGiaoDichHoan = @MaGiaoDichHoan)
            THROW 51052, N'Mã giao dịch hoàn tiền đã tồn tại.', 1;

        DECLARE @Paid DECIMAL(18,2), @Refunded DECIMAL(18,2), @MaThanhToan INT;
        SELECT TOP (1) @MaThanhToan = MaThanhToan
        FROM dbo.THANHTOAN
        WHERE MaDatTour = @MaDatTour
          AND LoaiGiaoDich = N'THANH_TOAN'
          AND TrangThai = N'Thành công'
        ORDER BY NgayThanhToan DESC, MaThanhToan DESC;
        SELECT @Paid = SUM(SoTien)
        FROM dbo.THANHTOAN WITH (UPDLOCK, HOLDLOCK)
        WHERE MaDatTour = @MaDatTour AND LoaiGiaoDich = N'THANH_TOAN' AND TrangThai = N'Thành công';
        IF ISNULL(@Paid, 0) = 0
            SELECT @Paid = CASE WHEN TrangThaiThanhToan = N'Đã thanh toán' THEN TongTien ELSE 0 END
            FROM dbo.DATTOUR WHERE MaDatTour = @MaDatTour;
        SELECT @Refunded = ISNULL(SUM(SoTien), 0)
        FROM dbo.HOANTIEN WITH (UPDLOCK, HOLDLOCK)
        WHERE MaDatTour = @MaDatTour AND TrangThai = N'DA_HOAN';

        SET @SoTienHoan = COALESCE(@SoTienHoan, @Requested);
        IF @SoTienHoan <= 0 OR @SoTienHoan > @Requested OR @Refunded + @SoTienHoan > @Paid
            THROW 51053, N'Số tiền hoàn vượt quá số tiền đã thanh toán còn lại.', 1;

        INSERT INTO dbo.HOANTIEN
            (MaYeuCau, MaDatTour, MaThanhToan, MaGiaoDichHoan, SoTien, PhuongThuc, TrangThai, GhiChu, MaNguoiXuLy)
        VALUES
            (@MaYeuCau, @MaDatTour, @MaThanhToan, @MaGiaoDichHoan, @SoTienHoan, @PhuongThuc, N'DA_HOAN', @GhiChu, @MaNguoiXuLy);
        DECLARE @MaHoanTien BIGINT = CONVERT(BIGINT, SCOPE_IDENTITY());

        INSERT INTO dbo.THANHTOAN
            (MaDatTour, LoaiGiaoDich, PhuongThuc, SoTien, MaGiaoDich, TrangThai, GhiChu)
        VALUES
            (@MaDatTour, N'HOAN_TIEN', @PhuongThuc, @SoTienHoan, @MaGiaoDichHoan, N'Thành công', @GhiChu);

        UPDATE dbo.YEUCAU_HOANTIEN_DOILICH
        SET TrangThai = N'DA_DUYET', PhanHoiAdmin = @GhiChu, NgayXuLy = SYSUTCDATETIME()
        WHERE MaYeuCau = @MaYeuCau;
        UPDATE dbo.DATTOUR
        SET TrangThaiThanhToan = CASE WHEN @Refunded + @SoTienHoan >= @Paid
                                      THEN N'Đã hoàn tiền' ELSE N'Hoàn tiền một phần' END,
            UpdatedAt = SYSUTCDATETIME()
        WHERE MaDatTour = @MaDatTour;

        INSERT INTO dbo.AUDITLOG (MaNguoiThucHien, HanhDong, DuLieuMoi)
        VALUES (@MaNguoiXuLy, N'HOAN_TIEN_DA_DUYET',
                CONCAT(N'Mã yêu cầu: ', @MaYeuCau, N'; Mã hoàn: ', @MaHoanTien,
                       N'; Số tiền: ', @SoTienHoan, N'; Giao dịch: ', @MaGiaoDichHoan));
        COMMIT TRANSACTION;
        SELECT @MaHoanTien AS MaHoanTien, @MaDatTour AS MaDatTour, @SoTienHoan AS SoTien;
    END TRY
    BEGIN CATCH
        IF XACT_STATE() <> 0 ROLLBACK TRANSACTION;
        THROW;
    END CATCH;
END;
GO
