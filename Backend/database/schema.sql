/*
  Delta Travel SQL Server schema.
  Safe to rerun: preserves existing rows and only creates missing objects or columns.
  Run against the already-deployed application database, not master.
*/
SET XACT_ABORT ON;
GO

IF OBJECT_ID(N'dbo.NGUOIDUNG', N'U') IS NULL
BEGIN
    CREATE TABLE dbo.NGUOIDUNG (
        MaNguoiDung INT IDENTITY(1,1) NOT NULL CONSTRAINT PK_NGUOIDUNG PRIMARY KEY,
        HoTen NVARCHAR(100) NOT NULL,
        Email VARCHAR(100) NOT NULL,
        SoDienThoai VARCHAR(15) NOT NULL,
        MatKhau VARCHAR(255) NOT NULL,
        DiaChi NVARCHAR(200) NULL,
        TrangThai BIT NOT NULL CONSTRAINT DF_NGUOIDUNG_TrangThai DEFAULT (1),
        NgayTao DATETIME2(0) NOT NULL CONSTRAINT DF_NGUOIDUNG_NgayTao DEFAULT (SYSUTCDATETIME())
    );
END;
GO
IF COL_LENGTH(N'dbo.NGUOIDUNG', N'VaiTro') IS NULL
    ALTER TABLE dbo.NGUOIDUNG ADD VaiTro NVARCHAR(30) NOT NULL CONSTRAINT DF_NGUOIDUNG_VaiTro DEFAULT (N'CUSTOMER');
IF COL_LENGTH(N'dbo.NGUOIDUNG', N'Avatar') IS NULL
    ALTER TABLE dbo.NGUOIDUNG ADD Avatar NVARCHAR(500) NULL;
GO

IF OBJECT_ID(N'dbo.DANHMUC', N'U') IS NULL
BEGIN
    CREATE TABLE dbo.DANHMUC (
        MaDanhMuc INT IDENTITY(1,1) NOT NULL CONSTRAINT PK_DANHMUC PRIMARY KEY,
        TenDanhMuc NVARCHAR(100) NOT NULL,
        MoTa NVARCHAR(MAX) NULL
    );
END;
GO

IF OBJECT_ID(N'dbo.TOUR', N'U') IS NULL
BEGIN
    CREATE TABLE dbo.TOUR (
        MaTour INT IDENTITY(1,1) NOT NULL CONSTRAINT PK_TOUR PRIMARY KEY,
        MaDanhMuc INT NOT NULL,
        TenTour NVARCHAR(200) NOT NULL,
        MoTaChiTiet NVARCHAR(MAX) NULL,
        LichTrinhTongQuan NVARCHAR(500) NULL,
        GiaKhuyenNghi DECIMAL(18,2) NOT NULL,
        HinhAnhDaiDien NVARCHAR(500) NULL,
        TrangThai BIT NOT NULL CONSTRAINT DF_TOUR_TrangThai DEFAULT (1)
    );
END;
GO
IF COL_LENGTH(N'dbo.TOUR', N'Slug') IS NULL ALTER TABLE dbo.TOUR ADD Slug VARCHAR(180) NULL;
IF COL_LENGTH(N'dbo.TOUR', N'TourCode') IS NULL ALTER TABLE dbo.TOUR ADD TourCode VARCHAR(40) NULL;
IF COL_LENGTH(N'dbo.TOUR', N'Region') IS NULL ALTER TABLE dbo.TOUR ADD Region NVARCHAR(30) NOT NULL CONSTRAINT DF_TOUR_Region DEFAULT (N'north');
IF COL_LENGTH(N'dbo.TOUR', N'Duration') IS NULL ALTER TABLE dbo.TOUR ADD Duration NVARCHAR(30) NOT NULL CONSTRAINT DF_TOUR_Duration DEFAULT (N'3N2Đ');
IF COL_LENGTH(N'dbo.TOUR', N'Departure') IS NULL ALTER TABLE dbo.TOUR ADD Departure NVARCHAR(255) NOT NULL CONSTRAINT DF_TOUR_Departure DEFAULT (N'Hà Nội / TP.HCM');
IF COL_LENGTH(N'dbo.TOUR', N'Transport') IS NULL ALTER TABLE dbo.TOUR ADD Transport NVARCHAR(255) NOT NULL CONSTRAINT DF_TOUR_Transport DEFAULT (N'Xe du lịch');
IF COL_LENGTH(N'dbo.TOUR', N'OriginalPrice') IS NULL ALTER TABLE dbo.TOUR ADD OriginalPrice DECIMAL(18,2) NULL;
IF COL_LENGTH(N'dbo.TOUR', N'FlashSale') IS NULL ALTER TABLE dbo.TOUR ADD FlashSale BIT NOT NULL CONSTRAINT DF_TOUR_FlashSale DEFAULT (0);
IF COL_LENGTH(N'dbo.TOUR', N'Badge') IS NULL ALTER TABLE dbo.TOUR ADD Badge NVARCHAR(80) NULL;
IF COL_LENGTH(N'dbo.TOUR', N'InclusionsJson') IS NULL ALTER TABLE dbo.TOUR ADD InclusionsJson NVARCHAR(MAX) NOT NULL CONSTRAINT DF_TOUR_InclusionsJson DEFAULT (N'[]');
IF COL_LENGTH(N'dbo.TOUR', N'ExclusionsJson') IS NULL ALTER TABLE dbo.TOUR ADD ExclusionsJson NVARCHAR(MAX) NOT NULL CONSTRAINT DF_TOUR_ExclusionsJson DEFAULT (N'[]');
IF COL_LENGTH(N'dbo.TOUR', N'TermsJson') IS NULL ALTER TABLE dbo.TOUR ADD TermsJson NVARCHAR(MAX) NOT NULL CONSTRAINT DF_TOUR_TermsJson DEFAULT (N'[]');
IF COL_LENGTH(N'dbo.TOUR', N'ItineraryJson') IS NULL ALTER TABLE dbo.TOUR ADD ItineraryJson NVARCHAR(MAX) NOT NULL CONSTRAINT DF_TOUR_ItineraryJson DEFAULT (N'[]');
IF COL_LENGTH(N'dbo.TOUR', N'UpdatedAt') IS NULL ALTER TABLE dbo.TOUR ADD UpdatedAt DATETIME2(0) NOT NULL CONSTRAINT DF_TOUR_UpdatedAt DEFAULT (SYSUTCDATETIME());
GO

IF OBJECT_ID(N'dbo.HINHANH_TOUR', N'U') IS NULL
BEGIN
    CREATE TABLE dbo.HINHANH_TOUR (
        MaHinhAnh INT IDENTITY(1,1) NOT NULL CONSTRAINT PK_HINHANH_TOUR PRIMARY KEY,
        MaTour INT NOT NULL,
        DuongDanAnh NVARCHAR(500) NOT NULL,
        GhiChu NVARCHAR(200) NULL,
        LaAnhDaiDien BIT NOT NULL CONSTRAINT DF_HINHANH_TOUR_DaiDien DEFAULT (0),
        ThuTu INT NOT NULL CONSTRAINT DF_HINHANH_TOUR_ThuTu DEFAULT (0)
    );
END;
GO
IF COL_LENGTH(N'dbo.HINHANH_TOUR', N'LaAnhDaiDien') IS NULL
    ALTER TABLE dbo.HINHANH_TOUR ADD LaAnhDaiDien BIT NOT NULL CONSTRAINT DF_HINHANH_TOUR_DaiDien DEFAULT (0);
IF COL_LENGTH(N'dbo.HINHANH_TOUR', N'ThuTu') IS NULL
    ALTER TABLE dbo.HINHANH_TOUR ADD ThuTu INT NOT NULL CONSTRAINT DF_HINHANH_TOUR_ThuTu DEFAULT (0);
GO

IF OBJECT_ID(N'dbo.LICH_TRINH_DETAIL', N'U') IS NULL
BEGIN
    CREATE TABLE dbo.LICH_TRINH_DETAIL (
        MaLichTrinh INT IDENTITY(1,1) NOT NULL CONSTRAINT PK_LICH_TRINH_DETAIL PRIMARY KEY,
        MaTour INT NOT NULL,
        NgayThu INT NOT NULL,
        TieuDeNgay NVARCHAR(200) NOT NULL,
        NoiDungChiTiet NVARCHAR(MAX) NOT NULL,
        BuaAn NVARCHAR(100) NULL,
        ThuTu INT NOT NULL CONSTRAINT DF_LICH_TRINH_ThuTu DEFAULT (1)
    );
END;
GO
IF COL_LENGTH(N'dbo.LICH_TRINH_DETAIL', N'ThuTu') IS NULL
    ALTER TABLE dbo.LICH_TRINH_DETAIL ADD ThuTu INT NOT NULL CONSTRAINT DF_LICH_TRINH_ThuTu DEFAULT (1);
GO

IF OBJECT_ID(N'dbo.CHUYENKHOIHANH', N'U') IS NULL
BEGIN
    CREATE TABLE dbo.CHUYENKHOIHANH (
        MaChuyen INT IDENTITY(1,1) NOT NULL CONSTRAINT PK_CHUYENKHOIHANH PRIMARY KEY,
        MaTour INT NOT NULL,
        NgayKhoiHanh DATETIME2(0) NOT NULL,
        NgayKetThuc DATETIME2(0) NOT NULL,
        GiaThucTe DECIMAL(18,2) NOT NULL,
        SoChoToiDa INT NOT NULL,
        SoChoDaDat INT NOT NULL CONSTRAINT DF_CHUYEN_SoChoDaDat DEFAULT (0),
        TrangThaiChuyen NVARCHAR(50) NOT NULL CONSTRAINT DF_CHUYEN_TrangThaiChuyen DEFAULT (N'Mở bán')
    );
END;
GO

IF OBJECT_ID(N'dbo.DATTOUR', N'U') IS NULL
BEGIN
    CREATE TABLE dbo.DATTOUR (
        MaDatTour INT IDENTITY(1,1) NOT NULL CONSTRAINT PK_DATTOUR PRIMARY KEY,
        MaKhachHang INT NOT NULL,
        MaChuyen INT NOT NULL,
        NgayDat DATETIME2(0) NOT NULL CONSTRAINT DF_DATTOUR_NgayDat DEFAULT (SYSUTCDATETIME()),
        SoLuongKhach INT NOT NULL,
        TongTien DECIMAL(18,2) NOT NULL,
        TrangThaiDat NVARCHAR(50) NOT NULL CONSTRAINT DF_DATTOUR_TrangThaiDat DEFAULT (N'Chờ xác nhận'),
        TrangThaiThanhToan NVARCHAR(50) NOT NULL CONSTRAINT DF_DATTOUR_TrangThaiThanhToan DEFAULT (N'Chưa thanh toán')
    );
END;
GO
IF COL_LENGTH(N'dbo.DATTOUR', N'BookingId') IS NULL ALTER TABLE dbo.DATTOUR ADD BookingId NVARCHAR(36) NULL;
IF COL_LENGTH(N'dbo.DATTOUR', N'Reference') IS NULL ALTER TABLE dbo.DATTOUR ADD Reference VARCHAR(30) NULL;
IF COL_LENGTH(N'dbo.DATTOUR', N'IdempotencyKey') IS NULL ALTER TABLE dbo.DATTOUR ADD IdempotencyKey NVARCHAR(100) NULL;
IF COL_LENGTH(N'dbo.DATTOUR', N'PayloadFingerprint') IS NULL ALTER TABLE dbo.DATTOUR ADD PayloadFingerprint VARCHAR(64) NULL;
IF COL_LENGTH(N'dbo.DATTOUR', N'TourTitleSnapshot') IS NULL ALTER TABLE dbo.DATTOUR ADD TourTitleSnapshot NVARCHAR(255) NULL;
IF COL_LENGTH(N'dbo.DATTOUR', N'CustomerName') IS NULL ALTER TABLE dbo.DATTOUR ADD CustomerName NVARCHAR(120) NULL;
IF COL_LENGTH(N'dbo.DATTOUR', N'CustomerPhone') IS NULL ALTER TABLE dbo.DATTOUR ADD CustomerPhone VARCHAR(20) NULL;
IF COL_LENGTH(N'dbo.DATTOUR', N'CustomerEmail') IS NULL ALTER TABLE dbo.DATTOUR ADD CustomerEmail VARCHAR(254) NULL;
IF COL_LENGTH(N'dbo.DATTOUR', N'Note') IS NULL ALTER TABLE dbo.DATTOUR ADD Note NVARCHAR(500) NULL;
IF COL_LENGTH(N'dbo.DATTOUR', N'Adults') IS NULL ALTER TABLE dbo.DATTOUR ADD Adults INT NOT NULL CONSTRAINT DF_DATTOUR_Adults DEFAULT (1);
IF COL_LENGTH(N'dbo.DATTOUR', N'Children') IS NULL ALTER TABLE dbo.DATTOUR ADD Children INT NOT NULL CONSTRAINT DF_DATTOUR_Children DEFAULT (0);
IF COL_LENGTH(N'dbo.DATTOUR', N'Infants') IS NULL ALTER TABLE dbo.DATTOUR ADD Infants INT NOT NULL CONSTRAINT DF_DATTOUR_Infants DEFAULT (0);
IF COL_LENGTH(N'dbo.DATTOUR', N'SubtotalPrice') IS NULL ALTER TABLE dbo.DATTOUR ADD SubtotalPrice DECIMAL(18,2) NOT NULL CONSTRAINT DF_DATTOUR_Subtotal DEFAULT (0);
IF COL_LENGTH(N'dbo.DATTOUR', N'DiscountAmount') IS NULL ALTER TABLE dbo.DATTOUR ADD DiscountAmount DECIMAL(18,2) NOT NULL CONSTRAINT DF_DATTOUR_Discount DEFAULT (0);
IF COL_LENGTH(N'dbo.DATTOUR', N'VoucherCode') IS NULL ALTER TABLE dbo.DATTOUR ADD VoucherCode VARCHAR(50) NULL;
IF COL_LENGTH(N'dbo.DATTOUR', N'VoucherName') IS NULL ALTER TABLE dbo.DATTOUR ADD VoucherName NVARCHAR(150) NULL;
IF COL_LENGTH(N'dbo.DATTOUR', N'PaymentEvidence') IS NULL ALTER TABLE dbo.DATTOUR ADD PaymentEvidence NVARCHAR(250) NULL;
IF COL_LENGTH(N'dbo.DATTOUR', N'PaymentConfirmedAt') IS NULL ALTER TABLE dbo.DATTOUR ADD PaymentConfirmedAt DATETIME2(0) NULL;
IF COL_LENGTH(N'dbo.DATTOUR', N'CancellationReason') IS NULL ALTER TABLE dbo.DATTOUR ADD CancellationReason NVARCHAR(1000) NULL;
IF COL_LENGTH(N'dbo.DATTOUR', N'ExpiresAt') IS NULL ALTER TABLE dbo.DATTOUR ADD ExpiresAt DATETIME2(0) NULL;
IF COL_LENGTH(N'dbo.DATTOUR', N'UpdatedAt') IS NULL ALTER TABLE dbo.DATTOUR ADD UpdatedAt DATETIME2(0) NOT NULL CONSTRAINT DF_DATTOUR_UpdatedAt DEFAULT (SYSUTCDATETIME());
GO
IF COL_LENGTH(N'dbo.DATTOUR', N'ThoiHanGiuCho') IS NOT NULL
    EXEC sys.sp_executesql N'
        UPDATE dbo.DATTOUR
        SET ExpiresAt = ThoiHanGiuCho
        WHERE ExpiresAt IS NULL AND ThoiHanGiuCho IS NOT NULL;';
GO

IF OBJECT_ID(N'dbo.CHITIET_HANHKHACH', N'U') IS NULL
BEGIN
    CREATE TABLE dbo.CHITIET_HANHKHACH (
        MaHanhKhach INT IDENTITY(1,1) NOT NULL CONSTRAINT PK_CHITIET_HANHKHACH PRIMARY KEY,
        MaDatTour INT NOT NULL,
        HoTen NVARCHAR(100) NOT NULL,
        NgaySinh DATE NULL,
        GioiTinh NVARCHAR(10) NULL,
        SoDienThoai VARCHAR(15) NULL
    );
END;
GO

IF OBJECT_ID(N'dbo.THANHTOAN', N'U') IS NULL
BEGIN
    CREATE TABLE dbo.THANHTOAN (
        MaThanhToan INT IDENTITY(1,1) NOT NULL CONSTRAINT PK_THANHTOAN PRIMARY KEY,
        MaDatTour INT NOT NULL,
        LoaiGiaoDich NVARCHAR(20) NOT NULL CONSTRAINT DF_THANHTOAN_LoaiGiaoDich DEFAULT (N'THANH_TOAN'),
        PhuongThuc NVARCHAR(50) NOT NULL,
        SoTien DECIMAL(18,2) NOT NULL,
        NgayThanhToan DATETIME2(0) NOT NULL CONSTRAINT DF_THANHTOAN_Ngay DEFAULT (SYSUTCDATETIME()),
        MaGiaoDich VARCHAR(100) NULL,
        TrangThai NVARCHAR(50) NOT NULL CONSTRAINT DF_THANHTOAN_TrangThai DEFAULT (N'Thành công'),
        GhiChu NVARCHAR(500) NULL
    );
END;
GO
IF COL_LENGTH(N'dbo.THANHTOAN', N'LoaiGiaoDich') IS NULL
    ALTER TABLE dbo.THANHTOAN ADD LoaiGiaoDich NVARCHAR(20) NOT NULL CONSTRAINT DF_THANHTOAN_LoaiGiaoDich DEFAULT (N'THANH_TOAN');
IF COL_LENGTH(N'dbo.THANHTOAN', N'GhiChu') IS NULL
    ALTER TABLE dbo.THANHTOAN ADD GhiChu NVARCHAR(500) NULL;
GO

DECLARE @LoaiGiaoDichConstraint NVARCHAR(MAX);
SELECT @LoaiGiaoDichConstraint = definition
FROM sys.check_constraints
WHERE parent_object_id = OBJECT_ID(N'dbo.THANHTOAN')
  AND name = N'CK_THANHTOAN_LoaiGiaoDich';

IF @LoaiGiaoDichConstraint IS NULL
   OR CHARINDEX(N'THANH_TOAN', @LoaiGiaoDichConstraint) = 0
   OR CHARINDEX(N'HOAN_TIEN', @LoaiGiaoDichConstraint) = 0
   OR CHARINDEX(N'NOT', UPPER(@LoaiGiaoDichConstraint)) > 0
   OR CHARINDEX(N'<>', @LoaiGiaoDichConstraint) > 0
   OR CHARINDEX(N'!=', @LoaiGiaoDichConstraint) > 0
BEGIN
    DECLARE @AllowedLoaiGiaoDich NVARCHAR(MAX) = N'N''THANH_TOAN'', N''HOAN_TIEN''';
    DECLARE @ConstraintSql NVARCHAR(MAX);

    SELECT @AllowedLoaiGiaoDich = @AllowedLoaiGiaoDich + COALESCE((
        SELECT N',N' + QUOTENAME(existing.LoaiGiaoDich, '''')
        FROM (
            SELECT DISTINCT LoaiGiaoDich
            FROM dbo.THANHTOAN
            WHERE LoaiGiaoDich NOT IN (N'THANH_TOAN', N'HOAN_TIEN')
        ) AS existing
        FOR XML PATH(''), TYPE
    ).value('.', 'NVARCHAR(MAX)'), N'');

    IF @LoaiGiaoDichConstraint IS NOT NULL
        ALTER TABLE dbo.THANHTOAN DROP CONSTRAINT CK_THANHTOAN_LoaiGiaoDich;

    SET @ConstraintSql = N'
        ALTER TABLE dbo.THANHTOAN WITH CHECK
        ADD CONSTRAINT CK_THANHTOAN_LoaiGiaoDich
        CHECK (LoaiGiaoDich IN (' + @AllowedLoaiGiaoDich + N'));
        ALTER TABLE dbo.THANHTOAN CHECK CONSTRAINT CK_THANHTOAN_LoaiGiaoDich;';
    EXEC sys.sp_executesql @ConstraintSql;
END;
GO

IF OBJECT_ID(N'dbo.DANHGIA', N'U') IS NULL
BEGIN
    CREATE TABLE dbo.DANHGIA (
        MaDanhGia INT IDENTITY(1,1) NOT NULL CONSTRAINT PK_DANHGIA PRIMARY KEY,
        MaDatTour INT NOT NULL,
        SoSao TINYINT NOT NULL CONSTRAINT DF_DANHGIA_SoSao DEFAULT (5),
        NoiDung NVARCHAR(1000) NULL,
        HinhAnh NVARCHAR(500) NULL,
        NgayDanhGia DATETIME2(0) NOT NULL CONSTRAINT DF_DANHGIA_Ngay DEFAULT (SYSUTCDATETIME()),
        TrangThaiHienThi BIT NOT NULL CONSTRAINT DF_DANHGIA_HienThi DEFAULT (1),
        PhanHoiAdmin NVARCHAR(1000) NULL
    );
END;
GO

IF OBJECT_ID(N'dbo.BAIVIET_QUANGBA', N'U') IS NULL
BEGIN
    CREATE TABLE dbo.BAIVIET_QUANGBA (
        MaBaiViet INT IDENTITY(1,1) NOT NULL CONSTRAINT PK_BAIVIET_QUANGBA PRIMARY KEY,
        TieuDe NVARCHAR(255) NOT NULL,
        Slug VARCHAR(255) NULL,
        TomTat NVARCHAR(500) NULL,
        NoiDung NVARCHAR(MAX) NOT NULL,
        HinhAnhDaiDien NVARCHAR(500) NULL,
        LuotXem INT NOT NULL CONSTRAINT DF_BAIVIET_LuotXem DEFAULT (0),
        NgayTao DATETIME2(0) NOT NULL CONSTRAINT DF_BAIVIET_NgayTao DEFAULT (SYSUTCDATETIME()),
        TrangThai BIT NOT NULL CONSTRAINT DF_BAIVIET_TrangThai DEFAULT (1),
        MaNguoiDang INT NULL
    );
END;
GO

IF OBJECT_ID(N'dbo.AUDITLOG', N'U') IS NULL
BEGIN
    CREATE TABLE dbo.AUDITLOG (
        MaLog BIGINT IDENTITY(1,1) NOT NULL CONSTRAINT PK_AUDITLOG PRIMARY KEY,
        MaNguoiThucHien INT NULL,
        HanhDong NVARCHAR(100) NOT NULL,
        DuLieuCu NVARCHAR(MAX) NULL,
        DuLieuMoi NVARCHAR(MAX) NULL,
        ThoiGian DATETIME2(0) NOT NULL CONSTRAINT DF_AUDITLOG_ThoiGian DEFAULT (SYSUTCDATETIME())
    );
END;
GO

IF OBJECT_ID(N'dbo.TOUR_YEUTHICH', N'U') IS NULL
BEGIN
    CREATE TABLE dbo.TOUR_YEUTHICH (
        MaYeuThich BIGINT IDENTITY(1,1) NOT NULL CONSTRAINT PK_TOUR_YEUTHICH PRIMARY KEY,
        MaNguoiDung INT NOT NULL,
        MaTour INT NOT NULL,
        NgayLuu DATETIME2(0) NOT NULL CONSTRAINT DF_TOUR_YEUTHICH_NgayLuu DEFAULT (SYSUTCDATETIME()),
        CONSTRAINT UQ_TOUR_YEUTHICH_UserTour UNIQUE (MaNguoiDung, MaTour)
    );
END;
GO

IF OBJECT_ID(N'dbo.LIENHE_TUVAN', N'U') IS NULL
BEGIN
    CREATE TABLE dbo.LIENHE_TUVAN (
        MaLienHe BIGINT IDENTITY(1,1) NOT NULL CONSTRAINT PK_LIENHE_TUVAN PRIMARY KEY,
        HoTen NVARCHAR(100) NOT NULL,
        Email VARCHAR(254) NULL,
        SoDienThoai VARCHAR(20) NOT NULL,
        NoiDung NVARCHAR(2000) NOT NULL,
        TrangThai NVARCHAR(30) NOT NULL CONSTRAINT DF_LIENHE_TrangThai DEFAULT (N'MOI'),
        GhiChuAdmin NVARCHAR(1000) NULL,
        NgayGui DATETIME2(0) NOT NULL CONSTRAINT DF_LIENHE_NgayGui DEFAULT (SYSUTCDATETIME())
    );
END;
GO

IF OBJECT_ID(N'dbo.BANNER_QUANGCAO', N'U') IS NULL
BEGIN
    CREATE TABLE dbo.BANNER_QUANGCAO (
        MaBanner INT IDENTITY(1,1) NOT NULL CONSTRAINT PK_BANNER_QUANGCAO PRIMARY KEY,
        TieuDe NVARCHAR(200) NOT NULL,
        HinhAnh NVARCHAR(500) NOT NULL,
        LienKet NVARCHAR(1000) NULL,
        ViTri NVARCHAR(50) NOT NULL,
        ThuTuHienThi INT NOT NULL CONSTRAINT DF_BANNER_ThuTu DEFAULT (0),
        TrangThai BIT NOT NULL CONSTRAINT DF_BANNER_TrangThai DEFAULT (1),
        NgayBatDau DATETIME2(0) NULL,
        NgayKetThuc DATETIME2(0) NULL,
        NgayTao DATETIME2(0) NOT NULL CONSTRAINT DF_BANNER_NgayTao DEFAULT (SYSUTCDATETIME())
    );
END;
GO

IF OBJECT_ID(N'dbo.YEUCAU_HOANTIEN_DOILICH', N'U') IS NULL
BEGIN
    CREATE TABLE dbo.YEUCAU_HOANTIEN_DOILICH (
        MaYeuCau INT IDENTITY(1,1) NOT NULL CONSTRAINT PK_YEUCAU_HOANTIEN_DOILICH PRIMARY KEY,
        MaDatTour INT NOT NULL,
        MaNguoiDung INT NOT NULL,
        LoaiYeuCau NVARCHAR(30) NOT NULL,
        LyDo NVARCHAR(1000) NOT NULL,
        SoTienYeuCauHoan DECIMAL(18,2) NULL,
        ThongTinNganHang NVARCHAR(500) NULL,
        TrangThai NVARCHAR(30) NOT NULL CONSTRAINT DF_YEUCAU_TrangThai DEFAULT (N'CHO_DUYET'),
        PhanHoiAdmin NVARCHAR(1000) NULL,
        NgayTao DATETIME2(0) NOT NULL CONSTRAINT DF_YEUCAU_NgayTao DEFAULT (SYSUTCDATETIME()),
        NgayXuLy DATETIME2(0) NULL
    );
END;
GO
IF COL_LENGTH(N'dbo.YEUCAU_HOANTIEN_DOILICH', N'MaNguoiDung') IS NULL
    ALTER TABLE dbo.YEUCAU_HOANTIEN_DOILICH ADD MaNguoiDung INT NULL;
GO
IF COL_LENGTH(N'dbo.YEUCAU_HOANTIEN_DOILICH', N'BankBin') IS NULL
    ALTER TABLE dbo.YEUCAU_HOANTIEN_DOILICH ADD BankBin VARCHAR(6) NULL;
IF COL_LENGTH(N'dbo.YEUCAU_HOANTIEN_DOILICH', N'BankName') IS NULL
    ALTER TABLE dbo.YEUCAU_HOANTIEN_DOILICH ADD BankName NVARCHAR(100) NULL;
IF COL_LENGTH(N'dbo.YEUCAU_HOANTIEN_DOILICH', N'AccountNumber') IS NULL
    ALTER TABLE dbo.YEUCAU_HOANTIEN_DOILICH ADD AccountNumber VARCHAR(19) NULL;
IF COL_LENGTH(N'dbo.YEUCAU_HOANTIEN_DOILICH', N'AccountName') IS NULL
    ALTER TABLE dbo.YEUCAU_HOANTIEN_DOILICH ADD AccountName NVARCHAR(70) NULL;
IF COL_LENGTH(N'dbo.YEUCAU_HOANTIEN_DOILICH', N'RefundReference') IS NULL
    ALTER TABLE dbo.YEUCAU_HOANTIEN_DOILICH ADD RefundReference VARCHAR(30) NULL;
GO
IF COL_LENGTH(N'dbo.YEUCAU_HOANTIEN_DOILICH', N'MaKhachHang') IS NOT NULL
    EXEC sys.sp_executesql N'
        UPDATE dbo.YEUCAU_HOANTIEN_DOILICH
        SET MaNguoiDung = MaKhachHang
        WHERE MaNguoiDung IS NULL AND MaKhachHang IS NOT NULL;';
GO
IF EXISTS (
    SELECT 1 FROM dbo.YEUCAU_HOANTIEN_DOILICH WHERE MaNguoiDung IS NULL
)
    THROW 51060, N'Cannot migrate refund requests: MaNguoiDung could not be mapped from legacy records.', 1;
IF EXISTS (
    SELECT 1 FROM sys.columns
    WHERE object_id = OBJECT_ID(N'dbo.YEUCAU_HOANTIEN_DOILICH')
      AND name = N'MaNguoiDung' AND is_nullable = 1
)
    ALTER TABLE dbo.YEUCAU_HOANTIEN_DOILICH ALTER COLUMN MaNguoiDung INT NOT NULL;
GO

IF OBJECT_ID(N'dbo.HOANTIEN', N'U') IS NULL
BEGIN
    CREATE TABLE dbo.HOANTIEN (
        MaHoanTien BIGINT IDENTITY(1,1) NOT NULL CONSTRAINT PK_HOANTIEN PRIMARY KEY,
        MaYeuCau INT NULL,
        MaDatTour INT NOT NULL,
        MaThanhToan INT NULL,
        MaGiaoDichHoan VARCHAR(100) NOT NULL,
        SoTien DECIMAL(18,2) NOT NULL,
        PhuongThuc NVARCHAR(50) NOT NULL,
        TrangThai NVARCHAR(30) NOT NULL CONSTRAINT DF_HOANTIEN_TrangThai DEFAULT (N'DA_HOAN'),
        GhiChu NVARCHAR(1000) NULL,
        MaNguoiXuLy INT NULL,
        NgayHoan DATETIME2(0) NOT NULL CONSTRAINT DF_HOANTIEN_NgayHoan DEFAULT (SYSUTCDATETIME()),
        CONSTRAINT UQ_HOANTIEN_GiaoDich UNIQUE (MaGiaoDichHoan),
        CONSTRAINT CK_HOANTIEN_SoTien CHECK (SoTien > 0)
    );
END;
GO

/* Persistent API sessions are kept in SQL Server; no local database fallback. */
IF OBJECT_ID(N'dbo.API_PHIENDANGNHAP', N'U') IS NULL
BEGIN
    CREATE TABLE dbo.API_PHIENDANGNHAP (
        TokenHash VARCHAR(64) NOT NULL CONSTRAINT PK_API_PHIENDANGNHAP PRIMARY KEY,
        MaNguoiDung INT NOT NULL,
        CsrfHash VARCHAR(64) NOT NULL,
        HetHan DATETIME2(0) NOT NULL,
        NgayTao DATETIME2(0) NOT NULL CONSTRAINT DF_API_PHIENDANGNHAP_NgayTao DEFAULT (SYSUTCDATETIME()),
        CONSTRAINT FK_API_PHIENDANGNHAP_NGUOIDUNG FOREIGN KEY (MaNguoiDung)
            REFERENCES dbo.NGUOIDUNG(MaNguoiDung) ON DELETE CASCADE
    );
END;
GO

IF NOT EXISTS (SELECT 1 FROM dbo.DANHMUC WHERE TenDanhMuc = N'Miền Bắc')
    INSERT INTO dbo.DANHMUC (TenDanhMuc, MoTa) VALUES (N'Miền Bắc', N'Tour khởi hành và điểm đến khu vực miền Bắc.');
IF NOT EXISTS (SELECT 1 FROM dbo.DANHMUC WHERE TenDanhMuc = N'Miền Trung')
    INSERT INTO dbo.DANHMUC (TenDanhMuc, MoTa) VALUES (N'Miền Trung', N'Tour khởi hành và điểm đến khu vực miền Trung.');
IF NOT EXISTS (SELECT 1 FROM dbo.DANHMUC WHERE TenDanhMuc = N'Miền Nam')
    INSERT INTO dbo.DANHMUC (TenDanhMuc, MoTa) VALUES (N'Miền Nam', N'Tour khởi hành và điểm đến khu vực miền Nam.');
GO

/* Preserve historical tables and add missing integrity rules without cascading booking history. */
IF NOT EXISTS (SELECT 1 FROM sys.foreign_key_columns fkc
    JOIN sys.foreign_keys fk ON fk.object_id = fkc.constraint_object_id
    WHERE fk.parent_object_id = OBJECT_ID(N'dbo.TOUR') AND fk.referenced_object_id = OBJECT_ID(N'dbo.DANHMUC')
      AND COL_NAME(fkc.parent_object_id, fkc.parent_column_id) = N'MaDanhMuc'
      AND COL_NAME(fkc.referenced_object_id, fkc.referenced_column_id) = N'MaDanhMuc')
    ALTER TABLE dbo.TOUR ADD CONSTRAINT FK_TOUR_DANHMUC FOREIGN KEY (MaDanhMuc) REFERENCES dbo.DANHMUC(MaDanhMuc);
IF NOT EXISTS (SELECT 1 FROM sys.foreign_key_columns fkc
    JOIN sys.foreign_keys fk ON fk.object_id = fkc.constraint_object_id
    WHERE fk.parent_object_id = OBJECT_ID(N'dbo.HINHANH_TOUR') AND fk.referenced_object_id = OBJECT_ID(N'dbo.TOUR')
      AND COL_NAME(fkc.parent_object_id, fkc.parent_column_id) = N'MaTour'
      AND COL_NAME(fkc.referenced_object_id, fkc.referenced_column_id) = N'MaTour')
    ALTER TABLE dbo.HINHANH_TOUR ADD CONSTRAINT FK_HINHANH_TOUR_TOUR FOREIGN KEY (MaTour) REFERENCES dbo.TOUR(MaTour) ON DELETE CASCADE;
IF NOT EXISTS (SELECT 1 FROM sys.foreign_key_columns fkc
    JOIN sys.foreign_keys fk ON fk.object_id = fkc.constraint_object_id
    WHERE fk.parent_object_id = OBJECT_ID(N'dbo.LICH_TRINH_DETAIL') AND fk.referenced_object_id = OBJECT_ID(N'dbo.TOUR')
      AND COL_NAME(fkc.parent_object_id, fkc.parent_column_id) = N'MaTour'
      AND COL_NAME(fkc.referenced_object_id, fkc.referenced_column_id) = N'MaTour')
    ALTER TABLE dbo.LICH_TRINH_DETAIL ADD CONSTRAINT FK_LICH_TRINH_TOUR FOREIGN KEY (MaTour) REFERENCES dbo.TOUR(MaTour) ON DELETE CASCADE;
IF NOT EXISTS (SELECT 1 FROM sys.foreign_key_columns fkc
    JOIN sys.foreign_keys fk ON fk.object_id = fkc.constraint_object_id
    WHERE fk.parent_object_id = OBJECT_ID(N'dbo.CHUYENKHOIHANH') AND fk.referenced_object_id = OBJECT_ID(N'dbo.TOUR')
      AND COL_NAME(fkc.parent_object_id, fkc.parent_column_id) = N'MaTour'
      AND COL_NAME(fkc.referenced_object_id, fkc.referenced_column_id) = N'MaTour')
    ALTER TABLE dbo.CHUYENKHOIHANH ADD CONSTRAINT FK_CHUYEN_TOUR FOREIGN KEY (MaTour) REFERENCES dbo.TOUR(MaTour);
IF NOT EXISTS (SELECT 1 FROM sys.foreign_key_columns fkc
    JOIN sys.foreign_keys fk ON fk.object_id = fkc.constraint_object_id
    WHERE fk.parent_object_id = OBJECT_ID(N'dbo.DATTOUR') AND fk.referenced_object_id = OBJECT_ID(N'dbo.NGUOIDUNG')
      AND COL_NAME(fkc.parent_object_id, fkc.parent_column_id) = N'MaKhachHang'
      AND COL_NAME(fkc.referenced_object_id, fkc.referenced_column_id) = N'MaNguoiDung')
    ALTER TABLE dbo.DATTOUR ADD CONSTRAINT FK_DATTOUR_NGUOIDUNG FOREIGN KEY (MaKhachHang) REFERENCES dbo.NGUOIDUNG(MaNguoiDung);
IF NOT EXISTS (SELECT 1 FROM sys.foreign_key_columns fkc
    JOIN sys.foreign_keys fk ON fk.object_id = fkc.constraint_object_id
    WHERE fk.parent_object_id = OBJECT_ID(N'dbo.DATTOUR') AND fk.referenced_object_id = OBJECT_ID(N'dbo.CHUYENKHOIHANH')
      AND COL_NAME(fkc.parent_object_id, fkc.parent_column_id) = N'MaChuyen'
      AND COL_NAME(fkc.referenced_object_id, fkc.referenced_column_id) = N'MaChuyen')
    ALTER TABLE dbo.DATTOUR ADD CONSTRAINT FK_DATTOUR_CHUYEN FOREIGN KEY (MaChuyen) REFERENCES dbo.CHUYENKHOIHANH(MaChuyen);
IF NOT EXISTS (SELECT 1 FROM sys.foreign_key_columns fkc
    JOIN sys.foreign_keys fk ON fk.object_id = fkc.constraint_object_id
    WHERE fk.parent_object_id = OBJECT_ID(N'dbo.CHITIET_HANHKHACH') AND fk.referenced_object_id = OBJECT_ID(N'dbo.DATTOUR')
      AND COL_NAME(fkc.parent_object_id, fkc.parent_column_id) = N'MaDatTour'
      AND COL_NAME(fkc.referenced_object_id, fkc.referenced_column_id) = N'MaDatTour')
    ALTER TABLE dbo.CHITIET_HANHKHACH ADD CONSTRAINT FK_HANHKHACH_DATTOUR FOREIGN KEY (MaDatTour) REFERENCES dbo.DATTOUR(MaDatTour);
IF NOT EXISTS (SELECT 1 FROM sys.foreign_key_columns fkc
    JOIN sys.foreign_keys fk ON fk.object_id = fkc.constraint_object_id
    WHERE fk.parent_object_id = OBJECT_ID(N'dbo.THANHTOAN') AND fk.referenced_object_id = OBJECT_ID(N'dbo.DATTOUR')
      AND COL_NAME(fkc.parent_object_id, fkc.parent_column_id) = N'MaDatTour'
      AND COL_NAME(fkc.referenced_object_id, fkc.referenced_column_id) = N'MaDatTour')
    ALTER TABLE dbo.THANHTOAN ADD CONSTRAINT FK_THANHTOAN_DATTOUR FOREIGN KEY (MaDatTour) REFERENCES dbo.DATTOUR(MaDatTour);
IF NOT EXISTS (SELECT 1 FROM sys.foreign_key_columns fkc
    JOIN sys.foreign_keys fk ON fk.object_id = fkc.constraint_object_id
    WHERE fk.parent_object_id = OBJECT_ID(N'dbo.DANHGIA') AND fk.referenced_object_id = OBJECT_ID(N'dbo.DATTOUR')
      AND COL_NAME(fkc.parent_object_id, fkc.parent_column_id) = N'MaDatTour'
      AND COL_NAME(fkc.referenced_object_id, fkc.referenced_column_id) = N'MaDatTour')
    ALTER TABLE dbo.DANHGIA ADD CONSTRAINT FK_DANHGIA_DATTOUR FOREIGN KEY (MaDatTour) REFERENCES dbo.DATTOUR(MaDatTour);
IF NOT EXISTS (SELECT 1 FROM sys.foreign_key_columns fkc
    JOIN sys.foreign_keys fk ON fk.object_id = fkc.constraint_object_id
    WHERE fk.parent_object_id = OBJECT_ID(N'dbo.BAIVIET_QUANGBA') AND fk.referenced_object_id = OBJECT_ID(N'dbo.NGUOIDUNG')
      AND COL_NAME(fkc.parent_object_id, fkc.parent_column_id) = N'MaNguoiDang'
      AND COL_NAME(fkc.referenced_object_id, fkc.referenced_column_id) = N'MaNguoiDung')
    ALTER TABLE dbo.BAIVIET_QUANGBA ADD CONSTRAINT FK_BAIVIET_NGUOIDANG FOREIGN KEY (MaNguoiDang) REFERENCES dbo.NGUOIDUNG(MaNguoiDung);
IF NOT EXISTS (SELECT 1 FROM sys.foreign_key_columns fkc
    JOIN sys.foreign_keys fk ON fk.object_id = fkc.constraint_object_id
    WHERE fk.parent_object_id = OBJECT_ID(N'dbo.TOUR_YEUTHICH') AND fk.referenced_object_id = OBJECT_ID(N'dbo.NGUOIDUNG')
      AND COL_NAME(fkc.parent_object_id, fkc.parent_column_id) = N'MaNguoiDung'
      AND COL_NAME(fkc.referenced_object_id, fkc.referenced_column_id) = N'MaNguoiDung')
    ALTER TABLE dbo.TOUR_YEUTHICH ADD CONSTRAINT FK_YEUTHICH_NGUOIDUNG FOREIGN KEY (MaNguoiDung) REFERENCES dbo.NGUOIDUNG(MaNguoiDung) ON DELETE CASCADE;
IF NOT EXISTS (SELECT 1 FROM sys.foreign_key_columns fkc
    JOIN sys.foreign_keys fk ON fk.object_id = fkc.constraint_object_id
    WHERE fk.parent_object_id = OBJECT_ID(N'dbo.TOUR_YEUTHICH') AND fk.referenced_object_id = OBJECT_ID(N'dbo.TOUR')
      AND COL_NAME(fkc.parent_object_id, fkc.parent_column_id) = N'MaTour'
      AND COL_NAME(fkc.referenced_object_id, fkc.referenced_column_id) = N'MaTour')
    ALTER TABLE dbo.TOUR_YEUTHICH ADD CONSTRAINT FK_YEUTHICH_TOUR FOREIGN KEY (MaTour) REFERENCES dbo.TOUR(MaTour) ON DELETE CASCADE;
IF NOT EXISTS (SELECT 1 FROM sys.foreign_key_columns fkc
    JOIN sys.foreign_keys fk ON fk.object_id = fkc.constraint_object_id
    WHERE fk.parent_object_id = OBJECT_ID(N'dbo.YEUCAU_HOANTIEN_DOILICH') AND fk.referenced_object_id = OBJECT_ID(N'dbo.DATTOUR')
      AND COL_NAME(fkc.parent_object_id, fkc.parent_column_id) = N'MaDatTour'
      AND COL_NAME(fkc.referenced_object_id, fkc.referenced_column_id) = N'MaDatTour')
    ALTER TABLE dbo.YEUCAU_HOANTIEN_DOILICH ADD CONSTRAINT FK_YEUCAU_DATTOUR FOREIGN KEY (MaDatTour) REFERENCES dbo.DATTOUR(MaDatTour);
IF NOT EXISTS (SELECT 1 FROM sys.foreign_key_columns fkc
    JOIN sys.foreign_keys fk ON fk.object_id = fkc.constraint_object_id
    WHERE fk.parent_object_id = OBJECT_ID(N'dbo.YEUCAU_HOANTIEN_DOILICH') AND fk.referenced_object_id = OBJECT_ID(N'dbo.NGUOIDUNG')
      AND COL_NAME(fkc.parent_object_id, fkc.parent_column_id) = N'MaNguoiDung'
      AND COL_NAME(fkc.referenced_object_id, fkc.referenced_column_id) = N'MaNguoiDung')
    ALTER TABLE dbo.YEUCAU_HOANTIEN_DOILICH ADD CONSTRAINT FK_YEUCAU_NGUOIDUNG FOREIGN KEY (MaNguoiDung) REFERENCES dbo.NGUOIDUNG(MaNguoiDung);
IF NOT EXISTS (SELECT 1 FROM sys.foreign_key_columns fkc
    JOIN sys.foreign_keys fk ON fk.object_id = fkc.constraint_object_id
    WHERE fk.parent_object_id = OBJECT_ID(N'dbo.HOANTIEN') AND fk.referenced_object_id = OBJECT_ID(N'dbo.YEUCAU_HOANTIEN_DOILICH')
      AND COL_NAME(fkc.parent_object_id, fkc.parent_column_id) = N'MaYeuCau'
      AND COL_NAME(fkc.referenced_object_id, fkc.referenced_column_id) = N'MaYeuCau')
    ALTER TABLE dbo.HOANTIEN ADD CONSTRAINT FK_HOANTIEN_YEUCAU FOREIGN KEY (MaYeuCau) REFERENCES dbo.YEUCAU_HOANTIEN_DOILICH(MaYeuCau);
IF NOT EXISTS (SELECT 1 FROM sys.foreign_key_columns fkc
    JOIN sys.foreign_keys fk ON fk.object_id = fkc.constraint_object_id
    WHERE fk.parent_object_id = OBJECT_ID(N'dbo.HOANTIEN') AND fk.referenced_object_id = OBJECT_ID(N'dbo.DATTOUR')
      AND COL_NAME(fkc.parent_object_id, fkc.parent_column_id) = N'MaDatTour'
      AND COL_NAME(fkc.referenced_object_id, fkc.referenced_column_id) = N'MaDatTour')
    ALTER TABLE dbo.HOANTIEN ADD CONSTRAINT FK_HOANTIEN_DATTOUR FOREIGN KEY (MaDatTour) REFERENCES dbo.DATTOUR(MaDatTour);
IF NOT EXISTS (SELECT 1 FROM sys.foreign_key_columns fkc
    JOIN sys.foreign_keys fk ON fk.object_id = fkc.constraint_object_id
    WHERE fk.parent_object_id = OBJECT_ID(N'dbo.HOANTIEN') AND fk.referenced_object_id = OBJECT_ID(N'dbo.THANHTOAN')
      AND COL_NAME(fkc.parent_object_id, fkc.parent_column_id) = N'MaThanhToan'
      AND COL_NAME(fkc.referenced_object_id, fkc.referenced_column_id) = N'MaThanhToan')
    ALTER TABLE dbo.HOANTIEN ADD CONSTRAINT FK_HOANTIEN_THANHTOAN FOREIGN KEY (MaThanhToan) REFERENCES dbo.THANHTOAN(MaThanhToan);
IF NOT EXISTS (SELECT 1 FROM sys.foreign_key_columns fkc
    JOIN sys.foreign_keys fk ON fk.object_id = fkc.constraint_object_id
    WHERE fk.parent_object_id = OBJECT_ID(N'dbo.HOANTIEN') AND fk.referenced_object_id = OBJECT_ID(N'dbo.NGUOIDUNG')
      AND COL_NAME(fkc.parent_object_id, fkc.parent_column_id) = N'MaNguoiXuLy'
      AND COL_NAME(fkc.referenced_object_id, fkc.referenced_column_id) = N'MaNguoiDung')
    ALTER TABLE dbo.HOANTIEN ADD CONSTRAINT FK_HOANTIEN_ADMIN FOREIGN KEY (MaNguoiXuLy) REFERENCES dbo.NGUOIDUNG(MaNguoiDung);
GO

IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE object_id = OBJECT_ID(N'dbo.NGUOIDUNG') AND name IN (N'UX_NGUOIDUNG_Email', N'UQ_NGUOIDUNG_Email'))
    CREATE UNIQUE INDEX UX_NGUOIDUNG_Email ON dbo.NGUOIDUNG(Email);
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE object_id = OBJECT_ID(N'dbo.NGUOIDUNG') AND name IN (N'IX_NGUOIDUNG_SoDienThoai', N'UX_NGUOIDUNG_SoDienThoai'))
    CREATE INDEX IX_NGUOIDUNG_SoDienThoai ON dbo.NGUOIDUNG(SoDienThoai);
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE object_id = OBJECT_ID(N'dbo.TOUR') AND name = N'UX_TOUR_Slug')
    CREATE UNIQUE INDEX UX_TOUR_Slug ON dbo.TOUR(Slug) WHERE Slug IS NOT NULL;
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE object_id = OBJECT_ID(N'dbo.TOUR') AND name = N'UX_TOUR_TourCode')
    CREATE UNIQUE INDEX UX_TOUR_TourCode ON dbo.TOUR(TourCode) WHERE TourCode IS NOT NULL;
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE object_id = OBJECT_ID(N'dbo.CHUYENKHOIHANH') AND name = N'IX_CHUYEN_TOUR_NGAY')
    CREATE INDEX IX_CHUYEN_TOUR_NGAY ON dbo.CHUYENKHOIHANH(MaTour, NgayKhoiHanh) INCLUDE (SoChoToiDa, SoChoDaDat, TrangThaiChuyen, GiaThucTe);
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE object_id = OBJECT_ID(N'dbo.DATTOUR') AND name = N'UX_DATTOUR_BookingId')
    CREATE UNIQUE INDEX UX_DATTOUR_BookingId ON dbo.DATTOUR(BookingId) WHERE BookingId IS NOT NULL;
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE object_id = OBJECT_ID(N'dbo.DATTOUR') AND name = N'UX_DATTOUR_Reference')
    CREATE UNIQUE INDEX UX_DATTOUR_Reference ON dbo.DATTOUR(Reference) WHERE Reference IS NOT NULL;
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE object_id = OBJECT_ID(N'dbo.DATTOUR') AND name = N'UX_DATTOUR_Idempotency')
    CREATE UNIQUE INDEX UX_DATTOUR_Idempotency ON dbo.DATTOUR(MaKhachHang, IdempotencyKey) WHERE IdempotencyKey IS NOT NULL;
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE object_id = OBJECT_ID(N'dbo.DATTOUR') AND name = N'IX_DATTOUR_User_Date')
    CREATE INDEX IX_DATTOUR_User_Date ON dbo.DATTOUR(MaKhachHang, NgayDat DESC) INCLUDE (MaChuyen, TongTien, TrangThaiDat, TrangThaiThanhToan);
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE object_id = OBJECT_ID(N'dbo.DATTOUR') AND name = N'IX_DATTOUR_Status')
    CREATE INDEX IX_DATTOUR_Status ON dbo.DATTOUR(TrangThaiDat, NgayDat DESC);
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE object_id = OBJECT_ID(N'dbo.THANHTOAN') AND name IN (N'IX_THANHTOAN_MaGiaoDich', N'UX_THANHTOAN_MaGiaoDich'))
    CREATE INDEX IX_THANHTOAN_MaGiaoDich ON dbo.THANHTOAN(MaGiaoDich) WHERE MaGiaoDich IS NOT NULL;
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE object_id = OBJECT_ID(N'dbo.AUDITLOG') AND name = N'IX_AUDITLOG_ThoiGian')
    CREATE INDEX IX_AUDITLOG_ThoiGian ON dbo.AUDITLOG(ThoiGian DESC) INCLUDE (HanhDong, MaNguoiThucHien);
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE object_id = OBJECT_ID(N'dbo.LICH_TRINH_DETAIL') AND name = N'UX_LICH_TRINH_TOUR_DAY_ORDER')
    CREATE UNIQUE INDEX UX_LICH_TRINH_TOUR_DAY_ORDER ON dbo.LICH_TRINH_DETAIL(MaTour, NgayThu, ThuTu);
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE object_id = OBJECT_ID(N'dbo.HINHANH_TOUR') AND name = N'IX_HINHANH_TOUR_ORDER')
    CREATE INDEX IX_HINHANH_TOUR_ORDER ON dbo.HINHANH_TOUR(MaTour, ThuTu);
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE object_id = OBJECT_ID(N'dbo.YEUCAU_HOANTIEN_DOILICH') AND name = N'IX_YEUCAU_DATTOUR_STATUS')
    CREATE INDEX IX_YEUCAU_DATTOUR_STATUS ON dbo.YEUCAU_HOANTIEN_DOILICH(MaDatTour, TrangThai, NgayTao DESC);
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE object_id = OBJECT_ID(N'dbo.YEUCAU_HOANTIEN_DOILICH') AND name = N'UX_YEUCAU_RefundReference')
    CREATE UNIQUE INDEX UX_YEUCAU_RefundReference ON dbo.YEUCAU_HOANTIEN_DOILICH(RefundReference)
    WHERE RefundReference IS NOT NULL AND RefundReference <> '';
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE object_id = OBJECT_ID(N'dbo.HOANTIEN') AND name = N'IX_HOANTIEN_DATTOUR')
    CREATE INDEX IX_HOANTIEN_DATTOUR ON dbo.HOANTIEN(MaDatTour, NgayHoan DESC);
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE object_id = OBJECT_ID(N'dbo.BAIVIET_QUANGBA') AND name IN (N'UX_BAIVIET_Slug', N'UQ_BAIVIET_Slug'))
    CREATE UNIQUE INDEX UX_BAIVIET_Slug ON dbo.BAIVIET_QUANGBA(Slug) WHERE Slug IS NOT NULL;
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE object_id = OBJECT_ID(N'dbo.API_PHIENDANGNHAP') AND name = N'IX_API_PHIENDANGNHAP_User_Expiry')
    CREATE INDEX IX_API_PHIENDANGNHAP_User_Expiry ON dbo.API_PHIENDANGNHAP(MaNguoiDung, HetHan);
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE object_id = OBJECT_ID(N'dbo.DANHGIA') AND name IN (N'UX_DANHGIA_DATTOUR', N'UQ_DANHGIA_MaDatTour'))
    CREATE UNIQUE INDEX UX_DANHGIA_DATTOUR ON dbo.DANHGIA(MaDatTour);
GO

/* Backfill deterministic API identifiers for legacy bookings before the unique indexes are used. */
UPDATE dbo.DATTOUR
SET BookingId = LOWER(CONVERT(VARCHAR(36), NEWID()))
WHERE BookingId IS NULL;
UPDATE dbo.DATTOUR
SET Reference = CONCAT('BK', RIGHT(CONCAT('0000000000', CONVERT(VARCHAR(10), MaDatTour)), 10))
WHERE Reference IS NULL;
GO
