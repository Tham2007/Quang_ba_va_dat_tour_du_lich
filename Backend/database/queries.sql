/*
  Read-only query layer for the Delta Travel SQL Server schema.
  These views are safe to recreate and keep catalog/report queries centralized.
*/
SET ANSI_NULLS ON;
SET QUOTED_IDENTIFIER ON;
GO

CREATE OR ALTER VIEW dbo.vw_TourCatalog
AS
SELECT
    t.MaTour,
    t.Slug,
    t.TenTour,
    t.MaDanhMuc,
    d.TenDanhMuc,
    t.Region,
    t.Duration,
    t.Departure,
    t.Transport,
    t.MoTaChiTiet,
    t.LichTrinhTongQuan,
    t.ItineraryJson,
    t.GiaKhuyenNghi,
    COALESCE(t.OriginalPrice, t.GiaKhuyenNghi) AS OriginalPrice,
    t.HinhAnhDaiDien,
    t.FlashSale,
    t.Badge,
    t.InclusionsJson,
    t.ExclusionsJson,
    t.TermsJson,
    t.TrangThai,
    t.UpdatedAt
FROM dbo.TOUR AS t
JOIN dbo.DANHMUC AS d ON d.MaDanhMuc = t.MaDanhMuc;
GO

CREATE OR ALTER VIEW dbo.vw_TourSchedules
AS
SELECT
    c.MaChuyen,
    c.MaTour,
    c.NgayKhoiHanh,
    c.NgayKetThuc,
    c.GiaThucTe,
    c.SoChoToiDa,
    c.SoChoDaDat,
    CASE WHEN c.SoChoToiDa > c.SoChoDaDat THEN c.SoChoToiDa - c.SoChoDaDat ELSE 0 END AS SoChoConLai,
    c.TrangThaiChuyen
FROM dbo.CHUYENKHOIHANH AS c;
GO

CREATE OR ALTER VIEW dbo.vw_BookingDetails
AS
SELECT
    b.MaDatTour,
    b.BookingId,
    b.Reference,
    b.MaKhachHang,
    b.MaChuyen,
    c.MaTour,
    COALESCE(b.TourTitleSnapshot, t.TenTour) AS TenTour,
    b.CustomerName,
    b.CustomerPhone,
    b.CustomerEmail,
    b.Note,
    b.Adults,
    b.Children,
    b.Infants,
    b.SoLuongKhach,
    b.SubtotalPrice,
    b.DiscountAmount,
    b.TongTien,
    b.VoucherCode,
    b.VoucherName,
    b.TrangThaiDat,
    b.TrangThaiThanhToan,
    b.PaymentEvidence,
    b.PaymentConfirmedAt,
    b.CancellationReason,
    b.ExpiresAt,
    b.NgayDat,
    b.UpdatedAt
FROM dbo.DATTOUR AS b
JOIN dbo.CHUYENKHOIHANH AS c ON c.MaChuyen = b.MaChuyen
JOIN dbo.TOUR AS t ON t.MaTour = c.MaTour;
GO

CREATE OR ALTER VIEW dbo.vw_RefundLedger
AS
SELECT
    r.MaHoanTien,
    r.MaYeuCau,
    r.MaDatTour,
    b.BookingId,
    b.Reference,
    r.MaThanhToan,
    r.MaGiaoDichHoan,
    r.SoTien,
    r.PhuongThuc,
    r.TrangThai,
    r.GhiChu,
    r.MaNguoiXuLy,
    r.NgayHoan
FROM dbo.HOANTIEN AS r
JOIN dbo.DATTOUR AS b ON b.MaDatTour = r.MaDatTour;
GO

/* Recommended selective lookups used by the Node.js API. */
-- Catalog:
-- SELECT * FROM dbo.vw_TourCatalog WHERE TrangThai = 1 ORDER BY UpdatedAt DESC, MaTour;
-- Schedule list:
-- SELECT * FROM dbo.vw_TourSchedules WHERE MaTour = @MaTour AND TrangThaiChuyen = N'Mở bán'
--   AND NgayKhoiHanh >= SYSUTCDATETIME() ORDER BY NgayKhoiHanh;
-- Customer bookings:
-- SELECT * FROM dbo.vw_BookingDetails WHERE MaKhachHang = @MaKhachHang ORDER BY NgayDat DESC;
-- Refund queue:
-- SELECT * FROM dbo.YEUCAU_HOANTIEN_DOILICH WHERE TrangThai = N'CHO_DUYET' ORDER BY NgayTao;
-- Audit trail:
-- SELECT TOP (@Limit) * FROM dbo.AUDITLOG ORDER BY ThoiGian DESC, MaLog DESC;
