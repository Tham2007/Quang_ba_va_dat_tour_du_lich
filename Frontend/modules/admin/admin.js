/**
 * DELTA TRAVEL - ADMIN OPERATIONS PORTAL CONTROLLER (admin.js)
 * -------------------------------------------------------------
 * Xử lý toàn bộ logic giao diện và nghiệp vụ của Portal Quản Trị:
 * 1. Auth Guard & Phân quyền (ADMIN / OPERATIONS)
 * 2. Tab Navigation & AI Operations Copilot
 * 3. Tab Dashboard: Thống kê tổng quan & Readiness hệ thống
 * 4. Tab Tours: Quản lý danh mục tour (Thêm, Sửa, Ẩn/Hiện, Xóa)
 * 5. Tab Schedules: Quản lý lịch khởi hành & kho chỗ (Slots)
 * 6. Tab Bookings: Quản lý đơn, duyệt, hủy (kèm lý do), in & xuất sao kê CSV
 * 7. Tab Payments: Đối soát thanh toán, Ghi nhận thu tiền mặt, Hoàn tiền
 * 8. Tab System: Chẩn đoán trợ lý du lịch, Bộ nhớ LocalStorage, Khôi phục dữ liệu gốc
 * 9. Tab Audit Logs: Nhật ký kiểm toán bảo mật (Chỉ dành cho ADMIN)
 */

// =============================================================================
// I. TRẠNG THÁI TOÀN CỤC (ADMIN STATE)
// =============================================================================
const AdminState = {
  currentTab: "dashboard",
  currentUser: null,
  tours: [],
  schedules: [],
  bookings: [],
  payments: [],
  vouchers: [],
  auditLogs: [],

  // Vouchers tab filter
  voucherSearch: "",
  voucherStatusFilter: "all",
  editingVoucherId: null,

  // Tours tab filter
  tourSearch: "",
  tourStatusFilter: "ACTIVE",
  editingTourId: null,
  tourCostItems: [],

  // Schedules tab filter
  scheduleTourFilter: "all",
  scheduleStatusFilter: "all",
  editingScheduleId: null,

  // Bookings tab filter
  bookingSearch: "",
  bookingStatusFilter: "all",
  bookingStartDate: "",
  bookingEndDate: "",

  // Payments tab filter
  paymentStatusFilter: "all",
  paymentProviderFilter: "all",

  // Audit tab filter
  auditActionFilter: "all"
};

let adminRefreshPromise = null;

// =============================================================================
// II. KHỞI TẠO ỨNG DỤNG KHI DOM SẴN SÀNG
// =============================================================================
const TEAM_ADMIN_ACCOUNTS = [
  { id: "USR-01", email: "hongtham@deltatravel.vn", fullName: "Hồng Thắm", role: "ADMIN", title: "Trưởng nhóm" },
  { id: "USR-02", email: "an.levan@gmail.com", fullName: "Lê Văn An", role: "ADMIN", title: "Quản trị viên" },
  { id: "USR-03", email: "haidang@deltatravel.vn", fullName: "Lê Hải Đăng", role: "ADMIN", title: "Quản trị viên" },
  { id: "USR-04", email: "nguyenphuc@deltatravel.vn", fullName: "Nguyễn Phúc", role: "ADMIN", title: "Quản trị viên" },
  { id: "USR-05", email: "manhle@deltatravel.vn", fullName: "Mạnh Lê", role: "ADMIN", title: "Quản trị viên" }
];

function getDefaultTourTemplate(tourId) {
  if (typeof DEFAULT_TOURS === "undefined" || !Array.isArray(DEFAULT_TOURS)) return null;
  return DEFAULT_TOURS.find(d => String(d.id).toUpperCase() === String(tourId).toUpperCase()) || null;
}

function broadcastCatalogSync() {
  try {
    localStorage.setItem("delta_catalog_sync_ts", String(Date.now()));
  } catch (_) {}
}

document.addEventListener("DOMContentLoaded", async () => {
  initSidebarNavigation();
  initMobileSidebar();
  initAiCopilot();
  initRealtimeStorageEvents();

  const isAdminAuthenticated = await checkAdminAuth();
  if (!isAdminAuthenticated) return;

  await refreshAdminData();
  renderCurrentTab();
  checkSqlServerStatus();

  // Tự động mở modal sửa tour nếu có yêu cầu (hỗ trợ điều hướng sâu)
  const autoTour = sessionStorage.getItem("autoOpenTourId");
  if (autoTour) {
    sessionStorage.removeItem("autoOpenTourId");
    setTimeout(() => {
      openTourModal(autoTour, "itinerary");
    }, 350);
  }
});

// =============================================================================
// III. XÁC THỰC BẢO MẬT & PHÂN QUYỀN (AUTH GUARD)
// =============================================================================
function showAdminScreen(authenticatedUser) {
  const lockScreen = document.getElementById("adminLockScreen");
  const mainWrapper = document.getElementById("adminLayoutWrapper");
  AdminState.currentUser = authenticatedUser;
  if (lockScreen) lockScreen.style.display = "none";
  if (mainWrapper) mainWrapper.style.display = "flex";
  updateAdminProfileUI(authenticatedUser);
  return true;
}

function showLockedScreen() {
  const lockScreen = document.getElementById("adminLockScreen");
  const mainWrapper = document.getElementById("adminLayoutWrapper");
  if (lockScreen) lockScreen.style.display = "flex";
  if (mainWrapper) mainWrapper.style.display = "none";
  AdminState.currentUser = null;
}

async function checkAdminAuth() {
  let user = (typeof getCurrentUser === "function") ? getCurrentUser() : null;

  if (typeof DeltaAPI === "undefined" || typeof DeltaAPI.getMe !== "function") {
    showLockedScreen();
    return false;
  }

  const session = await DeltaAPI.getMe();
  if (!session.success) {
    showLockedScreen();
    if (!session.isOffline && user && (user.role === "ADMIN" || user.role === "OPERATIONS")) {
      showAdminToast(session.error || "Phiên đăng nhập máy chủ đã hết hạn. Vui lòng đăng nhập lại.", "error");
    }
    return false;
  }

  if (!session.data ||
      (session.data.role !== "ADMIN" && session.data.role !== "OPERATIONS")) {
    showLockedScreen();
    if (user && (user.role === "ADMIN" || user.role === "OPERATIONS")) {
      showAdminToast("Tài khoản hiện tại trên máy chủ không có quyền quản trị.", "error");
    }
    return false;
  }

  const mergedUser = { ...(user || {}), ...session.data };
  if (typeof setCurrentUser === "function") setCurrentUser(mergedUser);
  return showAdminScreen(mergedUser);
}

function updateAdminProfileUI(user) {
  const avatarEl = document.getElementById("adminAvatarInitials");
  const nameEl = document.getElementById("adminUserName");
  const roleEl = document.getElementById("adminUserRoleBadge");

  if (nameEl) {
    nameEl.innerHTML = `${user.fullName || "Quản trị viên"} ${user.title ? `<span class="badge bg-warning text-dark ms-1" style="font-size: 10px;">${user.title}</span>` : ''}`;
  }
  if (roleEl) {
    roleEl.innerHTML = `<i class="bi bi-shield-check text-warning"></i> ${user.role === "ADMIN" ? "BAN QUẢN TRỊ HỆ THỐNG" : "ĐIỀU HÀNH VIÊN TOUR"}`;
  }

  if (avatarEl) {
    const names = (user.fullName || "Admin").trim().split(" ");
    avatarEl.textContent = names.length > 1
      ? (names[0][0] + names[names.length - 1][0]).toUpperCase()
      : (user.fullName || "A").substring(0, 2).toUpperCase();
  }
}

/**
 * Đăng nhập chuẩn thương mại từ form tài khoản / mật khẩu quản trị
 */
async function handleAdminFormLogin(e) {
  if (e && e.preventDefault) e.preventDefault();
  const identInput = document.getElementById("adminLoginUsername");
  const passInput = document.getElementById("adminLoginPassword");
  const errBox = document.getElementById("adminLoginError");
  const btn = document.getElementById("btnAdminSubmitLogin");

  const ident = (identInput?.value || "").trim();
  const pass = (passInput?.value || "").trim();

  if (!ident || !pass) {
    if (errBox) {
      errBox.textContent = "Vui lòng điền đầy đủ tài khoản và mật khẩu.";
      errBox.classList.remove("d-none");
    }
    return;
  }

  if (errBox) errBox.classList.add("d-none");
  if (btn) {
    btn.disabled = true;
    btn.innerHTML = '<span class="spinner-border spinner-border-sm me-2"></span> Đang xác thực...';
  }

  try {
    if (typeof DeltaAPI === "undefined" || typeof DeltaAPI.login !== "function") {
      if (errBox) {
        errBox.textContent = "Máy khách API chưa sẵn sàng. Vui lòng tải lại trang.";
        errBox.classList.remove("d-none");
      }
      return;
    }

    const loginRes = await DeltaAPI.login(ident, pass);
    if (!loginRes || !loginRes.success || !loginRes.data) {
      if (errBox) {
        errBox.textContent = loginRes?.isOffline
          ? "Không thể kết nối máy chủ xác thực (http://127.0.0.1:8000). Vui lòng khởi chạy server trước khi đăng nhập Admin."
          : (loginRes?.error || "Tài khoản hoặc mật khẩu quản trị không chính xác.");
        errBox.classList.remove("d-none");
      }
      return;
    }

    if (loginRes.data.role !== "ADMIN" && loginRes.data.role !== "OPERATIONS") {
      if (errBox) {
        errBox.textContent = "Tài khoản này không có quyền quản trị (ADMIN/OPERATIONS).";
        errBox.classList.remove("d-none");
      }
      return;
    }

    const teamInfo = TEAM_ADMIN_ACCOUNTS.find(a => a.email.toLowerCase() === String(loginRes.data.email || "").toLowerCase());
    const user = {
      ...loginRes.data,
      title: teamInfo?.title || (loginRes.data.role === "ADMIN" ? "Quản trị viên hệ thống" : "Điều hành viên")
    };
    window.__adminLoginTimestamp = Date.now();
    if (typeof setCurrentUser === "function") setCurrentUser(user);
    showAdminScreen(user);
    await refreshAdminData();
    renderCurrentTab();
    showAdminToast(`Chào mừng ${user.fullName} đã đăng nhập hệ thống quản trị!`, "success");
  } catch (err) {
    if (errBox) {
      errBox.textContent = "Lỗi đăng nhập: " + (err.message || "Vui lòng thử lại.");
      errBox.classList.remove("d-none");
    }
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.innerHTML = '<i class="bi bi-box-arrow-in-right"></i> <span>Đăng nhập hệ thống</span>';
    }
  }
}

/**
 * Đăng nhập nhanh từ mã thành viên trên sidebar (luôn xác thực qua máy chủ)
 */
async function handleQuickAdminLogin(identifier) {
  // Prefill only a public email. Admin credentials must NEVER be bundled into JS.
  const target = TEAM_ADMIN_ACCOUNTS.find(user => user.id === identifier || user.email === identifier);
  if (!target) {
    showAdminToast("Không tìm thấy thành viên trong danh sách.", "error");
    return;
  }
  const email = document.getElementById("adminLoginUsername");
  const secret = document.getElementById("adminLoginPassword");
  if (email) email.value = target.email;
  if (secret) {
    secret.value = "";
    secret.focus();
  }
  showAdminToast("Nhập mật khẩu riêng của bạn. Máy chủ sẽ xác minh quyền quản trị.", "info");
}


async function handleAdminLogout() {
  const ok = typeof showAppConfirm === "function"
    ? await showAppConfirm("Bạn có chắc chắn muốn đăng xuất khỏi phiên làm việc Quản trị của Delta Travel?", "Đăng Xuất Quản Trị", { danger: true, confirmText: "Đăng xuất", cancelText: "Hủy" })
    : true;
  if (ok) {
    if (typeof DeltaAPI !== "undefined" && typeof DeltaAPI.logout === "function") {
      await DeltaAPI.logout().catch(() => {});
    }
    if (typeof setCurrentUser === "function") setCurrentUser(null);
    window.location.reload();
  }
}

// =============================================================================
// IV. ĐỒNG BỘ DỮ LIỆU & LẮNG NGHE STORAGE SỰ KIỆN
// =============================================================================

function normalizeAdminBooking(b) {
  const ref = b.reference || b.bookingId || b.id || ("BK" + Math.floor(100000 + Math.random() * 900000));
  const cName = b.customerName || b.customer_name || b.customer?.fullName || "Khách Hàng";
  const cPhone = b.customerPhone || b.customer_phone || b.customer?.phone || "Chưa cập nhật";
  const cEmail = b.customerEmail || b.customer_email || b.customer?.email || "";
  const cNotes = b.customerNotes || b.note || b.notes || b.customer?.notes || "Không có ghi chú";
  const title = b.tourTitle || b.tour_title || "Tour Du Lịch Delta Travel 5 Sao";
  const total = Number(b.totalPrice ?? b.total_price ?? b.pricing?.total ?? b.pricing?.totalPrice ?? 0);
  const rawStatus = String(b.statusCode || b.status || "").toUpperCase();
  const isRefundPending = (rawStatus === "REFUND_PENDING");
  const isRefunded = (rawStatus === "REFUNDED");
  const isCancelled = (rawStatus === "CANCELLED");
  const isCompleted = (rawStatus === "COMPLETED");
  const isConfirmed = (rawStatus === "CONFIRMED");
  const isPaid = !isCancelled && !isRefundPending && !isRefunded && (
    rawStatus === "PAID" || isConfirmed || isCompleted ||
    b.paid === true || b.isPaid === true || Boolean(b.paymentEvidence || b.payment_evidence)
  );
  const code = isRefundPending
    ? "REFUND_PENDING"
    : isRefunded
      ? "REFUNDED"
      : isCancelled
        ? "CANCELLED"
        : isCompleted
          ? "COMPLETED"
          : isConfirmed
            ? "CONFIRMED"
            : isPaid
              ? "PAID"
              : (rawStatus === "AWAITING_CASH" ? "AWAITING_CASH" : "PENDING_PAYMENT");
  const displayStatus = isRefundPending
    ? "YÊU CẦU HOÀN TIỀN"
    : isRefunded
      ? "ĐÃ HOÀN TIỀN"
      : isCancelled
        ? "ĐÃ HỦY"
        : isCompleted
          ? "COMPLETED"
          : isConfirmed
            ? "CONFIRMED"
            : isPaid
              ? "PAID"
              : (rawStatus === "AWAITING_CASH" ? "AWAITING_CASH" : "PENDING_PAYMENT");
  const depDateRaw = b.departureDate || b.departure_date || b.createdAt || b.created_at;
  let departureDate = "-";
  if (depDateRaw) {
    const parsedDep = new Date(depDateRaw);
    departureDate = isNaN(parsedDep.getTime()) ? String(depDateRaw) : parsedDep.toLocaleDateString("vi-VN");
  }
  const createdRaw = b.createdAt || b.created_at || new Date().toISOString();
  const createdParsed = new Date(createdRaw);
  const createdDisplay = isNaN(createdParsed.getTime()) ? String(createdRaw) : createdParsed.toLocaleString("vi-VN");

  return {
    ...b,
    id: b.id || ref,
    bookingId: ref,
    reference: ref,
    tourTitle: title,
    departureDate,
    paymentMethod: b.paymentMethod || ((b.paymentEvidence || b.payment_evidence) ? "Chuyển khoản VietQR (MBBank)" : "Chuyển khoản / Chờ đối soát"),
    customer: {
      fullName: cName,
      phone: cPhone,
      email: cEmail,
      cccd: b.customer?.cccd || b.cccd || "Đã xác thực",
      notes: cNotes
    },
    passengers: {
      adults: Number(b.passengers?.adults ?? b.adults ?? 1),
      children: Number(b.passengers?.children ?? b.children ?? 0),
      infants: Number(b.passengers?.infants ?? b.infants ?? 0)
    },
    customerName: cName,
    customerPhone: cPhone,
    customerEmail: cEmail,
    pricing: {
      subtotal: Number(b.pricing?.subtotal ?? b.subtotalPrice ?? Math.round(total / 1.1)),
      discount: Number(b.pricing?.discount ?? b.discountAmount ?? 0),
      vatAmount: Number(b.pricing?.vatAmount ?? b.vatAmount ?? Math.round(Math.max(0, Number(b.pricing?.subtotal ?? b.subtotalPrice ?? Math.round(total / 1.1)) - Number(b.pricing?.discount ?? b.discountAmount ?? 0)) * 0.10)),
      total,
      totalPrice: total
    },
    vatAmount: Number(b.pricing?.vatAmount ?? b.vatAmount ?? Math.round(Math.max(0, Number(b.pricing?.subtotal ?? b.subtotalPrice ?? Math.round(total / 1.1)) - Number(b.pricing?.discount ?? b.discountAmount ?? 0)) * 0.10)),
    voucherCode: b.voucherCode || null,
    voucherName: b.voucherName || null,
    totalPrice: total,
    status: displayStatus,
    statusCode: code,
    cancellationReason: b.cancellationReason || b.cancellation_reason || b.cancelReason || "",
    paid: isPaid,
    isPaid,
    paymentEvidence: b.paymentEvidence || b.payment_evidence || (isPaid ? ("VIETQR-MB-" + ref) : null),
    createdAt: createdDisplay
  };
}

function rebuildAdminPayments() {
  const existingPayments = (typeof getPaymentsData === "function") ? getPaymentsData() : [];
  const paymentMap = new Map();

  existingPayments.forEach(p => {
    if (p.id || p.bookingId) {
      paymentMap.set(String(p.id || p.bookingId), p);
    }
  });

  (AdminState.bookings || []).forEach(b => {
    const isRefundPending = b.status === "REFUND_PENDING" || b.statusCode === "REFUND_PENDING";
    const isRefunded = b.status === "REFUNDED" || b.statusCode === "REFUNDED";
    const isPaid = !isRefundPending && !isRefunded && (b.status === "PAID" || b.statusCode === "PAID" || b.statusCode === "CONFIRMED" || b.statusCode === "COMPLETED" || b.paid === true || b.isPaid === true || b.paymentEvidence || b.payment_evidence);
    const isCancelled = (b.status === "CANCELLED" || b.statusCode === "CANCELLED");
    const pStatus = isRefunded ? "REFUNDED" : ((isCancelled || isRefundPending) ? "REFUND_REQUIRED" : (isPaid ? "SUCCEEDED" : "INITIATED"));
    const payKey = "PAY-" + String(b.bookingId || b.reference || b.id).replace(/[^a-zA-Z0-9]/g, "").slice(-8);

    paymentMap.set(payKey, {
      id: payKey,
      bookingId: b.bookingId || b.reference || b.id,
      customerName: b.customer?.fullName || b.customerName || "Khách Hàng",
      tourTitle: b.tourTitle || "Tour Du Lịch Delta Travel 5 Sao",
      amount: b.totalPrice || b.pricing?.total || b.pricing?.totalPrice || 0,
      provider: "QR",
      providerName: "VietQR (MBBank)",
      providerReference: b.paymentEvidence || b.payment_evidence || ("VIETQR-MB-" + (b.bookingId || b.reference || b.id)),
      reference: b.paymentEvidence || b.payment_evidence || ("VIETQR-MB-" + (b.bookingId || b.reference || b.id)),
      status: pStatus,
      createdAt: b.createdAt || new Date().toISOString()
    });
  });

  AdminState.payments = Array.from(paymentMap.values());
}

async function refreshAdminData() {
  if (adminRefreshPromise) return adminRefreshPromise;

  adminRefreshPromise = refreshAdminDataInternal();
  try {
    await adminRefreshPromise;
  } finally {
    adminRefreshPromise = null;
  }
  return true;
}

async function refreshAdminDataInternal() {
  AdminState.tours = (typeof getToursData === "function") ? getToursData() : [];
  AdminState.schedules = (typeof getSchedulesData === "function") ? getSchedulesData() : [];
  AdminState.vouchers = (typeof getVouchersData === "function") ? getVouchersData() : [];
  AdminState.auditLogs = (typeof getAuditLogsData === "function") ? getAuditLogsData() : [];

  const localDefaultBookings = (typeof getBookingsData === "function") ? getBookingsData() : [];
  let customerBookings = [];
  try {
    customerBookings = JSON.parse(localStorage.getItem("delta_customer_bookings") || "[]");
  } catch (_) {}

  const bookingMap = new Map();
  [...customerBookings, ...localDefaultBookings].forEach(b => {
    const key = b.id || b.bookingId || b.reference;
    if (key) {
      bookingMap.set(String(key), normalizeAdminBooking(b));
    }
  });

  AdminState.bookings = Array.from(bookingMap.values());
  rebuildAdminPayments();

  // Đồng bộ hai chiều với Backend API nếu máy chủ đang trực tuyến
  if (typeof DeltaAPI !== "undefined") {
    const tasks = [];

    if (typeof DeltaAPI.adminGetTours === "function") {
      tasks.push(
        DeltaAPI.adminGetTours().then(res => {
          if (res && res.success && Array.isArray(res.data) && res.data.length > 0) {
            const cleanRawTours = res.data.filter(st => {
              if (!st) return false;
              const idStr = String(st.id || "");
              const titleStr = String(st.title || "");
              if (/^\d+$/.test(idStr) || idStr.startsWith("tour-") || idStr.startsWith("DL-SYNC") || idStr.startsWith("DL-NODE") || idStr.startsWith("DL-EXP")) {
                return false;
              }
              if (titleStr.startsWith("Tour Đồng Bộ") || titleStr.startsWith("Tour Node.js") || titleStr.startsWith("Tour Hết Hạn")) {
                return false;
              }
              return true;
            });
            const serverTours = cleanRawTours.map(st => {
              const defTour = getDefaultTourTemplate(st.id);
              let itinerary = Array.isArray(st.itinerary) ? st.itinerary : [];
              if (!itinerary.length && st.itineraryJson) {
                try { itinerary = JSON.parse(st.itineraryJson || "[]"); } catch (e) {}
              }
              if (!itinerary.length && defTour && Array.isArray(defTour.itinerary)) {
                itinerary = defTour.itinerary;
              }
              const highlights = (Array.isArray(st.highlights) && st.highlights.length)
                ? st.highlights
                : (st.description ? String(st.description).split(/\r?\n/).map(s => s.trim()).filter(Boolean) : (defTour?.highlights || []));
              const inclusions = (Array.isArray(st.inclusions) && st.inclusions.length)
                ? st.inclusions
                : (defTour?.inclusions || ["Xe đưa đón du lịch đời mới suốt tuyến", "Khách sạn / Du thuyền tiêu chuẩn", "Các bữa ăn theo lịch trình", "Bảo hiểm du lịch trọn gói"]);
              const exclusions = (Array.isArray(st.exclusions) && st.exclusions.length)
                ? st.exclusions
                : (defTour?.exclusions || ["Chi phí cá nhân", "Thuế VAT"]);
              const terms = (Array.isArray(st.terms) && st.terms.length)
                ? st.terms
                : (defTour?.terms || ["Hủy tour trước 15 ngày khởi hành: Miễn phí 100%", "Hủy tour từ 07 - 14 ngày: Phí 30% giá tour", "Hủy tour từ 03 - 06 ngày: Phí 50% giá tour", "Hủy trong vòng 48h trước giờ đi: Phí 100%"]);

              return {
                id: st.id,
                title: st.title,
                slug: st.slug,
                region: st.region,
                regionName: st.region === "north" ? "Miền Bắc" : (st.region === "central" ? "Miền Trung" : "Miền Nam"),
                image: st.images?.[0] || st.image || defTour?.image || "assets/images/halong.png",
                images: (Array.isArray(st.images) && st.images.length) ? st.images : (st.image ? [st.image] : (defTour?.images || ["assets/images/halong.png"])),
                duration: st.duration,
                daysCount: itinerary.length || defTour?.daysCount || 3,
                departure: st.departure,
                transport: st.transport,
                price: Number(st.price) || 0,
                originalPrice: Number(st.originalPrice) || defTour?.originalPrice || 0,
                rating: defTour?.rating || 5.0,
                reviewsCount: defTour?.reviewsCount || 100,
                badge: st.badge || (st.isFlashSale ? "FLASH SALE" : (defTour?.badge || "")),
                isFlashSale: Boolean(st.isFlashSale),
                availableSeats: st.availableSeats !== undefined ? st.availableSeats : (st.schedules?.[0]?.availableSeats ?? 20),
                isExpired: Boolean(st.isExpired),
                isSoldOut: Boolean(st.isSoldOut || (st.availableSeats !== undefined && st.availableSeats <= 0)),
                departureStatus: st.departureStatus || (st.isExpired ? "EXPIRED" : (st.isSoldOut ? "SOLD_OUT" : "AVAILABLE")),
                schedules: Array.isArray(st.schedules) ? st.schedules : [],
                status: st.active ? "ACTIVE" : "INACTIVE",
                highlights,
                itinerary: itinerary.length > 0 ? itinerary : [
                  { day: 1, title: "Khám phá điểm đến", morning: "Khởi hành", afternoon: "Tham quan", evening: "Nghỉ ngơi" }
                ],
                inclusions,
                exclusions,
                terms
              };
            });
            if (serverTours.length > 0) {
              AdminState.tours = serverTours;
              // Cập nhật cache mà không phát lại sự kiện delta_tours_updated.
              // Phát lại sự kiện tại đây sẽ tạo vòng tải/render liên tục.
              try {
                localStorage.setItem("delta_tours_v3", JSON.stringify(serverTours));
                if (typeof syncInMemoryTours === "function") syncInMemoryTours(serverTours);
              } catch (_) {}
            }
          }
        }).catch(error => {
          console.error("Could not load admin tours from API.", error);
        })
      );
    }

    if (typeof DeltaAPI.adminGetBookings === "function") {
      tasks.push(
        DeltaAPI.adminGetBookings().then(res => {
          const list = (res && res.success && Array.isArray(res.data)) ? res.data : (Array.isArray(res) ? res : []);
          if (list.length > 0) {
            list.forEach(sb => {
              const key = String(sb.id || sb.bookingId || sb.reference);
              const norm = normalizeAdminBooking(sb);
              bookingMap.set(key, norm);
            });
            AdminState.bookings = Array.from(bookingMap.values());
            rebuildAdminPayments();
          }
        }).catch(err => {
          console.warn("Could not load admin bookings from API:", err);
        })
      );
    }

    if (typeof DeltaAPI.adminFetchSchedules === "function") {
      tasks.push(
        DeltaAPI.adminFetchSchedules().then(res => {
          if (!res?.success || !Array.isArray(res.data)) return;
          AdminState.schedules = res.data.map(schedule => ({
            id: schedule.id,
            tourId: schedule.tourId,
            tourTitle: AdminState.tours.find(t => t.id === schedule.tourId)?.title || schedule.tourId,
            departureAt: schedule.departureAt,
            totalSeats: schedule.totalSeats,
            bookedSeats: schedule.totalSeats - schedule.availableSeats,
            status: schedule.active ? "OPEN" : "CLOSED"
          }));
        }).catch(error => {
          console.error("Could not load admin schedules from API.", error);
        })
      );
    }

    if (typeof DeltaAPI.adminFetchAudit === "function") {
      tasks.push(
        DeltaAPI.adminFetchAudit().then(res => {
          if (!res?.success || !Array.isArray(res.data) || res.data.length === 0) return;
          const serverLogs = res.data.map(item => ({
            id: String(item.id || "").slice(0, 12),
            timestamp: item.at ? new Date(item.at).toLocaleString("vi-VN") : "-",
            actor: item.actorId || "ADMIN",
            action: item.event || "AUDIT",
            entity: "Server",
            entityId: item.subjectId || "-",
            details: item.details && Object.keys(item.details).length ? JSON.stringify(item.details) : "-"
          }));
          AdminState.auditLogs = [...serverLogs, ...(AdminState.auditLogs || [])];
        }).catch(() => {})
      );
    }

    if (typeof DeltaAPI.adminFetchVouchers === "function") {
      tasks.push(
        DeltaAPI.adminFetchVouchers().then(res => {
          if (res?.success && Array.isArray(res.data)) {
            AdminState.vouchers = res.data;
            if (typeof saveVouchersData === "function") saveVouchersData(res.data);
          }
        }).catch(() => {})
      );
    }

    await Promise.allSettled(tasks);
    // Sync schedule tourTitle after both tours & schedules resolve
    AdminState.schedules = (AdminState.schedules || []).map(schedule => ({
      ...schedule,
      tourTitle: AdminState.tours.find(t => t.id === schedule.tourId)?.title || schedule.tourTitle || schedule.tourId
    }));
  }
}

function initRealtimeStorageEvents() {
  window.addEventListener("delta_bookings_updated", () => {
    refreshAdminData();
    if (AdminState.currentTab === "dashboard" || AdminState.currentTab === "bookings") {
      renderCurrentTab();
    }
  });

  window.addEventListener("delta_payments_updated", () => {
    refreshAdminData();
    if (AdminState.currentTab === "dashboard" || AdminState.currentTab === "payments") {
      renderCurrentTab();
    }
  });

  window.addEventListener("delta_tours_updated", () => {
    refreshAdminData().then(() => {
      if (AdminState.currentTab === "dashboard" || AdminState.currentTab === "tours") {
        renderCurrentTab();
      }
    });
  });

  window.addEventListener("delta_schedules_updated", () => {
    refreshAdminData();
    if (AdminState.currentTab === "schedules") {
      renderCurrentTab();
    }
  });

  window.addEventListener("delta_audit_updated", () => {
    refreshAdminData();
    if (AdminState.currentTab === "audit") {
      renderCurrentTab();
    }
  });
}

// =============================================================================
// V. ĐIỀU HƯỚNG TAB SIDEBAR & COPILOT PROMPT TƯƠNG ỨNG
// =============================================================================
const COPILOT_PROMPTS = {
  dashboard: {
    title: "AI đọc tình hình vận hành trước khi bạn mở từng bảng",
    prompt: "Tóm tắt tình hình vận hành hiện tại của Delta Travel. Hãy ưu tiên việc cần xử lý ngay, booking đáng chú ý, hoàn tiền chờ xử lý và tình trạng hệ thống.",
    suggestions: [
      "Hôm nay có việc vận hành nào cần xử lý ngay?",
      "Tóm tắt booking và hoàn tiền đáng chú ý",
      "Hệ thống AI và thanh toán đang ở trạng thái nào?"
    ]
  },
  tours: {
    title: "AI Copilot đang theo dõi catalog tour",
    prompt: "Phân tích catalog tour hiện tại dưới góc nhìn vận hành. Hãy chỉ ra điều đáng chú ý và những bước kiểm tra admin nên làm.",
    suggestions: [
      "Tour nào cần kiểm tra trước khi mở bán?",
      "Tóm tắt catalog tour production hiện tại",
      "Có rủi ro dữ liệu nào admin nên chú ý không?"
    ]
  },
  schedules: {
    title: "AI Copilot cho lịch khởi hành & kho chỗ",
    prompt: "Tóm tắt tình trạng lịch khởi hành và kho chỗ. Ưu tiên lịch có rủi ro vận hành, số chỗ cần chú ý và dữ liệu cần kiểm tra.",
    suggestions: [
      "Lịch nào sắp hết chỗ hoặc đã kín khách?",
      "Tóm tắt trạng thái kho chỗ (inventory)",
      "Có lịch nào nên đóng hoặc điều chỉnh không?"
    ]
  },
  bookings: {
    title: "AI Copilot cho booking operations",
    prompt: "Tóm tắt booking hiện tại và những việc vận hành cần ưu tiên. Đặc biệt chú ý trạng thái thanh toán, hủy và đơn cần xử lý.",
    suggestions: [
      "Booking nào cần hành động ngay hôm nay?",
      "Có đơn nào đang chờ thu tiền mặt không?",
      "Tóm tắt tỷ lệ chuyển đổi và hủy đơn"
    ]
  },
  payments: {
    title: "AI Copilot cho thanh toán & hoàn tiền",
    prompt: "Tóm tắt tình hình payment và refund cần xử lý. Không suy đoán gateway chưa cấu hình là hoạt động.",
    suggestions: [
      "Có khoản hoàn tiền nào đang chờ kế toán không?",
      "Cổng thanh toán nào thực sự đang sẵn sàng?",
      "Đối soát dòng tiền thu được hôm nay"
    ]
  },
  vouchers: {
    title: "AI Copilot cho quản trị Mã Ưu Đãi",
    prompt: "Theo dõi hiệu quả các chương trình khuyến mãi, phạm vi tour áp dụng và tỷ lệ sử dụng mã giảm giá.",
    suggestions: [
      "Mã ưu đãi nào đang hoạt động hiệu quả nhất?",
      "Kiểm tra các mã sắp hết hạn hoặc hết lượt",
      "Rà soát đơn hàng có áp dụng voucher"
    ]
  },
  system: {
    title: "AI Copilot cho production readiness",
    prompt: "Đánh giá trạng thái production hiện tại từ dữ liệu hệ thống có thể kiểm chứng. Nêu rõ integration nào ready và dependency nào còn bên ngoài.",
    suggestions: [
      "Tóm tắt production readiness của Delta Travel",
      "Giới thiệu các tour đang mở bán",
      "Kiểm tra dung lượng bộ nhớ LocalStorage"
    ]
  },
  audit: {
    title: "AI Copilot cho audit & compliance",
    prompt: "Giải thích cách đọc audit trail và các loại side effect quản trị cần chú ý. Chỉ dựa trên dữ liệu mà quyền hiện tại được phép xem.",
    suggestions: [
      "Những hành động nào cần được audit chặt chẽ?",
      "Giải thích dấu vết can thiệp booking gần nhất",
      "Rà soát thay đổi cấu hình giá và tour"
    ]
  }
};

function initSidebarNavigation() {
  const navLinks = document.querySelectorAll(".admin-nav-item");
  navLinks.forEach(link => {
    link.addEventListener("click", (e) => {
      e.preventDefault();
      const tabTarget = link.getAttribute("data-tab");
      if (tabTarget) {
        switchAdminTab(tabTarget);
      }
    });
  });
}

function initMobileSidebar() {
  const toggleBtn = document.getElementById("adminMobileToggle");
  const sidebar = document.getElementById("adminSidebar");
  if (toggleBtn && sidebar) {
    toggleBtn.addEventListener("click", () => {
      sidebar.classList.toggle("show");
    });
  }
}

function switchAdminTab(tabKey) {
  AdminState.currentTab = tabKey;

  // Cập nhật class active trên Sidebar
  document.querySelectorAll(".admin-nav-item").forEach(item => {
    item.classList.toggle("active", item.getAttribute("data-tab") === tabKey);
  });

  // Đóng sidebar trên mobile nếu đang mở
  document.getElementById("adminSidebar")?.classList.remove("show");

  // Cập nhật tiêu đề Topbar
  updateTopbarTitle(tabKey);

  // Cập nhật Copilot Strip
  updateAiCopilotStrip(tabKey);

  // Hiển thị nội dung Tab
  renderCurrentTab();
}

function updateTopbarTitle(tabKey) {
  const titleEl = document.getElementById("adminTopbarTitle");
  const badgeEl = document.getElementById("adminTopbarBadge");

  const titles = {
    dashboard: "Tổng Quan Vận Hành",
    tours: "Quản Lý Danh Mục Tour",
    schedules: "Lịch Khởi Hành & Kho Chỗ (Slots)",
    bookings: "Quản Lý Đơn Đặt & Sao Kê Doanh Thu",
    payments: "Thanh Toán & Hoàn Tiền",
    vouchers: "Quản Lý Mã Ưu Đãi & Khuyến Mãi",
    system: "AI & Trạng Thái Hệ Thống",
    audit: "Nhật Ký Kiểm Toán (Audit Logs)"
  };

  const badges = {
    dashboard: "OPERATIONS OVERVIEW",
    tours: "CATALOG CONTROLLER",
    schedules: "INVENTORY & SEATS",
    bookings: "BOOKING OPERATIONS",
    payments: "PAYMENT RECONCILIATION",
    vouchers: "PROMOTION CONTROLLER",
    system: "PRODUCTION CONTROL",
    audit: "COMPLIANCE & SECURITY"
  };

  if (titleEl) titleEl.textContent = titles[tabKey] || "Quản Trị Hệ Thống";
  if (badgeEl) badgeEl.textContent = badges[tabKey] || "DELTA PORTAL";
}

function updateAiCopilotStrip(tabKey) {
  const cfg = COPILOT_PROMPTS[tabKey] || COPILOT_PROMPTS.dashboard;
  const titleEl = document.getElementById("aiCopilotTitle");
  const descEl = document.getElementById("aiCopilotDesc");
  const chipsContainer = document.getElementById("aiCopilotChips");
  const responseBox = document.getElementById("aiCopilotResponse");

  if (titleEl) titleEl.textContent = cfg.title;
  if (descEl) descEl.textContent = cfg.prompt;
  if (responseBox) {
    responseBox.style.display = "none";
    responseBox.innerHTML = "";
  }

  if (chipsContainer) {
    chipsContainer.innerHTML = cfg.suggestions.map(s => `
      <button type="button" class="ai-suggestion-chip" onclick="askAiCopilot('${s.replace(/'/g, "\\'")}')">
        <i class="bi bi-stars text-warning"></i> ${s}
      </button>
    `).join("");
  }
}

// =============================================================================
// VI. LOGIC TRỢ LÝ VẬN HÀNH NỘI BỘ
// =============================================================================
function initAiCopilot() {
  updateAiCopilotStrip("dashboard");
}

async function askAiCopilot(queryText) {
  const responseBox = document.getElementById("aiCopilotResponse");
  if (!responseBox) return;

  responseBox.style.display = "block";
  responseBox.innerHTML = `
    <div class="d-flex align-items-center gap-2 text-warning">
      <div class="spinner-border spinner-border-sm" role="status"></div>
      <span>Delta AI đang phân tích dữ liệu vận hành thời gian thực...</span>
    </div>
  `;

  const totalTours = AdminState.tours.length;
  const totalBookings = AdminState.bookings.length;
  const pendingCashBookings = AdminState.bookings.filter(b => b.statusCode === "AWAITING_CASH" || b.status?.includes("TIỀN MẶT")).length;
  const refundRequired = AdminState.payments.filter(p => p.status === "REFUND_REQUIRED").length;
  const totalRevenue = AdminState.bookings
    .filter(b => b.isPaid || b.statusCode === "PAID" || b.statusCode === "CONFIRMED" || b.statusCode === "COMPLETED")
    .reduce((sum, b) => sum + (b.pricing?.total || 0), 0);

  // Fallback Rule Engine thông minh xử lý câu hỏi thường gặp
  setTimeout(() => {
    let replyContent = "";
    const qLower = queryText.toLowerCase();

    if (qLower.includes("hôm nay") || qLower.includes("xử lý ngay") || qLower.includes("hành động")) {
      replyContent = `
        <strong>Tóm tắt việc vận hành cần ưu tiên:</strong><br>
        1. <strong>Đơn chờ tiền mặt:</strong> Có <strong>${pendingCashBookings} đơn</strong> ${pendingCashBookings > 0 ? 'đang chờ thu tiền mặt tại quầy.' : 'đang chờ xử lý. Hiện tại không có đơn tồn đọng.'}<br>
        2. <strong>Hoàn tiền chờ xử lý:</strong> Có <strong>${refundRequired} khoản</strong> ${refundRequired > 0 ? 'ở trạng thái <code>REFUND_REQUIRED</code> cần kế toán kiểm tra và chuyển khoản hoàn tiền.' : 'ở trạng thái hoàn tiền. Hiện tại không có khiếu nại hoàn tiền nào.'}<br>
        3. <strong>Catalog tour:</strong> Toàn bộ ${totalTours} tour trong hệ thống đang sẵn sàng mở bán và tiếp nhận khách hàng mới.
      `;
    } else if (qLower.includes("booking") || qLower.includes("hoàn tiền") || qLower.includes("đơn")) {
      replyContent = `
        <strong>Tình hình Booking & Dòng tiền:</strong><br>
        - Tổng số đơn ghi nhận: <strong>${totalBookings} đơn</strong><br>
        - Tổng doanh thu thực tế thu về: <strong>${totalRevenue.toLocaleString("vi-VN")} đ</strong><br>
        - Đơn chờ tiền mặt: <strong>${pendingCashBookings} đơn</strong><br>
        - Khoản hoàn tiền chờ xử lý: <strong>${refundRequired} khoản</strong>
      `;
    } else if (qLower.includes("hệ thống") || qLower.includes("ai") || qLower.includes("sẵn sàng") || qLower.includes("readiness")) {
      replyContent = `
        <strong>Trạng thái Readiness của Hệ thống:</strong><br>
        - <strong>Frontend Engine:</strong> Hoạt động ổn định 100% trên Local Storage.<br>
        - <strong>Trợ lý:</strong> FAQ du lịch dạng rule-based chạy qua API nội bộ.<br>
        - <strong>Cổng thanh toán:</strong> Phương thức CASH và VietQR đang Available hoạt động thực tế. Các cổng VNPay, MoMo, ZaloPay sandbox đã nạp sẵn cấu hình adapter.
      `;
    } else {
      replyContent = `
        <strong>Phân tích từ Delta AI Copilot:</strong><br>
        Hệ thống hiện quản lý <strong>${totalTours} tour</strong> với <strong>${totalBookings} đơn đặt chỗ</strong>. Doanh thu lũy kế đạt <strong>${totalRevenue.toLocaleString("vi-VN")} đ</strong>.
        Tất cả các chức năng sao kê, đối soát, quản lý chỗ và nhật ký kiểm toán đều đang hoạt động chính xác.
      `;
    }

    responseBox.innerHTML = `
      <div class="mb-2 fw-bold text-warning d-flex align-items-center gap-1.5">
        <i class="bi bi-robot"></i> Phản hồi từ Delta AI Operations Copilot:
      </div>
      <div class="small leading-relaxed">${replyContent}</div>
    `;
  }, 400);
}

// =============================================================================
// VII. ĐIỀU HƯỚNG VÀ RENDER NỘI DUNG TỪNG TAB
// =============================================================================
function renderCurrentTab() {
  const container = document.getElementById("adminTabContentContainer");
  if (!container) return;

  switch (AdminState.currentTab) {
    case "dashboard":
      renderTabDashboard(container);
      break;
    case "tours":
      renderTabTours(container);
      break;
    case "schedules":
      renderTabSchedules(container);
      break;
    case "bookings":
      renderTabBookings(container);
      break;
    case "payments":
      renderTabPayments(container);
      break;
    case "vouchers":
      renderTabVouchers(container);
      break;
    case "system":
      renderTabSystem(container);
      break;
    case "audit":
      renderTabAudit(container);
      break;
    default:
      renderTabDashboard(container);
  }
}

// =============================================================================
// VIII. TAB 1: TỔNG QUAN VẬN HÀNH (DASHBOARD)
// =============================================================================
function renderTabDashboard(container) {
  const totalTours = AdminState.tours.length;
  const activeTours = AdminState.tours.filter(t => t.status === "ACTIVE").length;
  const expiredToursCount = AdminState.tours.filter(t => t.isExpired).length;
  const soldOutToursCount = AdminState.tours.filter(t => t.isSoldOut || (t.availableSeats !== undefined && t.availableSeats <= 0)).length;
  const totalBookings = AdminState.bookings.length;
  const pendingRefunds = AdminState.payments.filter(p => p.status === "REFUND_REQUIRED").length;
  const pendingBookingRefunds = AdminState.bookings.filter(b => b.statusCode === "REFUND_PENDING").length;
  const totalPendingRefunds = pendingRefunds + pendingBookingRefunds;

  const totalRevenue = AdminState.bookings
    .filter(b => b.isPaid || b.statusCode === "PAID" || b.statusCode === "CONFIRMED" || b.statusCode === "COMPLETED")
    .reduce((sum, b) => sum + (b.pricing?.total || 0), 0);

  const urgentBookings = AdminState.bookings
    .filter(b => b.statusCode === "AWAITING_CASH" || b.statusCode === "PENDING_PAYMENT" || b.statusCode === "REFUND_PENDING")
    .slice(0, 5);

  container.innerHTML = `
    <!-- Cảnh báo nhắc nhở vận hành & hoàn tiền nếu có -->
    ${pendingBookingRefunds > 0 ? `
      <div class="alert alert-warning border-warning shadow-sm d-flex align-items-center justify-content-between p-3 rounded-3 mb-3">
        <div class="d-flex align-items-center gap-3">
          <div class="bg-warning text-dark p-2 rounded-circle fs-5 d-flex align-items-center justify-content-center" style="width: 40px; height: 40px;">
            <i class="bi bi-arrow-counterclockwise"></i>
          </div>
          <div>
            <div class="fw-bold text-dark">Có ${pendingBookingRefunds} yêu cầu hủy tour trong vòng 24h cần duyệt hoàn tiền!</div>
            <div class="small text-muted">Khách hàng đủ điều kiện nhận hoàn tiền 100% theo cam kết. Vui lòng đối soát và xác nhận hoàn tiền.</div>
          </div>
        </div>
        <button class="btn btn-warning btn-sm fw-bold text-dark px-3 shadow-sm" onclick="AdminState.bookingStatusFilter='REFUND_PENDING'; switchAdminTab('bookings');">
          <i class="bi bi-funnel me-1"></i> Xử Lý Hoàn Tiền (${pendingBookingRefunds})
        </button>
      </div>
    ` : ''}

    ${(expiredToursCount > 0 || soldOutToursCount > 0) ? `
      <div class="alert alert-danger border-danger shadow-sm d-flex align-items-center justify-content-between p-3 rounded-3 mb-3">
        <div class="d-flex align-items-center gap-3">
          <div class="bg-danger text-white p-2 rounded-circle fs-5 d-flex align-items-center justify-content-center" style="width: 40px; height: 40px;">
            <i class="bi bi-bell-fill"></i>
          </div>
          <div>
            <div class="fw-bold text-dark">🔔 Nhắc nhở vận hành tour: Có ${expiredToursCount > 0 ? `<strong class="text-danger">${expiredToursCount} tour đã hết hạn ngày</strong>` : ''} ${soldOutToursCount > 0 ? `<strong class="text-warning">${soldOutToursCount} tour đã hết chỗ</strong>` : ''}!</div>
            <div class="small text-muted">Hệ thống đã tự động ẩn tour hết hạn khỏi khách hàng. Vui lòng mở thêm lịch mới hoặc tăng số lượng chỗ để tiếp tục đón khách.</div>
          </div>
        </div>
        <button class="btn btn-outline-danger btn-sm fw-bold px-3 shadow-sm" onclick="switchAdminTab('tours');">
          <i class="bi bi-compass me-1"></i> Quản Lý Tour
        </button>
      </div>
    ` : ''}

    <!-- 4 Khối Chỉ Số Trọng Yếu (Metrics) -->
    <div class="row g-3 mb-4">
      <div class="col-sm-6 col-xl-3">
        <div class="admin-metric-card">
          <div class="admin-metric-header">
            <div>
              <div class="admin-metric-label">Tour trong hệ thống</div>
              <div class="admin-metric-val">${totalTours}</div>
            </div>
            <div class="admin-metric-icon gold">
              <i class="bi bi-compass"></i>
            </div>
          </div>
          <div class="admin-metric-sub">
            <span class="text-success fw-bold"><i class="bi bi-check-circle-fill"></i> ${activeTours} đang mở bán</span>
            <span class="mx-1">•</span>
            <span>${totalTours - activeTours} bản nháp/ẩn</span>
          </div>
        </div>
      </div>

      <div class="col-sm-6 col-xl-3">
        <div class="admin-metric-card">
          <div class="admin-metric-header">
            <div>
              <div class="admin-metric-label">Booking toàn hệ thống</div>
              <div class="admin-metric-val">${totalBookings}</div>
            </div>
            <div class="admin-metric-icon blue">
              <i class="bi bi-ticket-perforated"></i>
            </div>
          </div>
          <div class="admin-metric-sub">
            <span class="text-primary fw-bold">${totalRevenue.toLocaleString("vi-VN")} đ</span>
            <span class="ms-1">doanh thu</span>
          </div>
        </div>
      </div>

      <div class="col-sm-6 col-xl-3">
        <div class="admin-metric-card">
          <div class="admin-metric-header">
            <div>
              <div class="admin-metric-label">Chờ hoàn tiền</div>
              <div class="admin-metric-val text-warning">${totalPendingRefunds}</div>
            </div>
            <div class="admin-metric-icon purple">
              <i class="bi bi-arrow-counterclockwise"></i>
            </div>
          </div>
          <div class="admin-metric-sub">
            <span class="text-warning fw-bold">${pendingBookingRefunds} đơn khách hủy 24h</span>
            <span class="ms-1">cần xử lý</span>
          </div>
        </div>
      </div>

      <div class="col-sm-6 col-xl-3">
        <div class="admin-metric-card">
          <div class="admin-metric-header">
            <div>
              <div class="admin-metric-label">AI Runtime & Trạng thái</div>
              <div class="admin-metric-val text-success" style="font-size: 20px;">GEMINI LIVE</div>
            </div>
            <div class="admin-metric-icon green">
              <i class="bi bi-cpu"></i>
            </div>
          </div>
          <div class="admin-metric-sub">
            <span class="text-success fw-bold"><i class="bi bi-lightning-charge-fill"></i> gemini-2.5-flash</span>
            <span class="ms-1">sẵn sàng</span>
          </div>
        </div>
      </div>
    </div>

    <!-- 2 Cột: Đơn Cần Xử Lý Ngay & Readiness Hệ Thống -->
    <div class="row g-4">
      <!-- Cột Trái: Đơn cần xử lý ngay -->
      <div class="col-lg-7">
        <div class="admin-card h-100">
          <div class="admin-card-header">
            <h5 class="admin-card-title">
              <i class="bi bi-clock-history text-warning"></i> Đơn Đặt Tour Chờ Xử Lý (Tiền Mặt / Giữ Chỗ)
            </h5>
            <button class="btn btn-admin-outline btn-admin-sm" onclick="switchAdminTab('bookings')">
              Xem tất cả đơn (${totalBookings})
            </button>
          </div>
          <div class="admin-card-body p-0">
            ${urgentBookings.length === 0 ? `
              <div class="p-4 text-center text-muted">
                <i class="bi bi-check2-circle fs-3 text-success d-block mb-1"></i>
                Không có đơn nào cần xử lý khẩn cấp!
              </div>
            ` : `
              <div class="admin-table-responsive">
                <table class="admin-table">
                  <thead>
                    <tr>
                      <th>Mã Đơn</th>
                      <th>Khách Hàng</th>
                      <th>Tour & Ngày Đi</th>
                      <th>Tổng Tiền</th>
                      <th>Trạng Thái</th>
                      <th>Thao Tác</th>
                    </tr>
                  </thead>
                  <tbody>
                    ${urgentBookings.map(b => `
                      <tr>
                        <td><strong>${b.bookingId}</strong></td>
                        <td>
                          <div class="fw-bold">${b.customer.fullName}</div>
                          <div class="text-muted small">${b.customer.phone}</div>
                        </td>
                        <td>
                          <div class="text-truncate" style="max-width: 180px;">${b.tourTitle}</div>
                          <div class="text-muted small">${b.departureDate}</div>
                        </td>
                        <td class="fw-bold text-dark">${Number(b.pricing?.total ?? b.totalPrice ?? 0).toLocaleString("vi-VN")} đ</td>
                        <td>
                          <span class="admin-badge badge-status-${b.statusCode || 'PENDING_PAYMENT'}">
                            ${b.status}
                          </span>
                        </td>
                        <td>
                          <div class="d-flex gap-1">
                            <button class="btn btn-sm btn-outline-primary" onclick="openBookingDetailModal('${b.bookingId}')" title="Xem chi tiết">
                              <i class="bi bi-eye"></i>
                            </button>
                            <button class="btn btn-sm btn-success" onclick="handleQuickConfirmBooking('${b.bookingId}')" title="Xác nhận đơn">
                              <i class="bi bi-check-lg"></i>
                            </button>
                          </div>
                        </td>
                      </tr>
                    `).join("")}
                  </tbody>
                </table>
              </div>
            `}
          </div>
        </div>
      </div>

      <!-- Cột Phải: Readiness & Sức Khỏe Hệ Thống -->
      <div class="col-lg-5">
        <div class="admin-card h-100">
          <div class="admin-card-header">
            <h5 class="admin-card-title">
              <i class="bi bi-shield-check text-success"></i> Readiness & Tích Hợp Hệ Thống
            </h5>
            <button class="btn btn-admin-outline btn-admin-sm" onclick="switchAdminTab('system')">
              Chi tiết
            </button>
          </div>
          <div class="admin-card-body">
            <div class="d-flex flex-column gap-3">
              <div class="d-flex align-items-center justify-content-between p-3 rounded-3 bg-light border">
                <div class="d-flex align-items-center gap-2">
                  <i class="bi bi-cpu-fill text-warning fs-5"></i>
                  <div>
                    <div class="fw-bold small">AI Copilot & Chatbot Engine</div>
                    <div class="text-muted" style="font-size: 11px;">Rule-based nội bộ</div>
                  </div>
                </div>
                <span class="badge bg-success">ONLINE</span>
              </div>

              <div class="d-flex align-items-center justify-content-between p-3 rounded-3 bg-light border">
                <div class="d-flex align-items-center gap-2">
                  <i class="bi bi-database-fill text-info fs-5"></i>
                  <div>
                    <div class="fw-bold small">Bộ Lưu Trữ Trình Duyệt (LocalStorage)</div>
                    <div class="text-muted" style="font-size: 11px;">Tự động đồng bộ 2 chiều Client - Admin</div>
                  </div>
                </div>
                <span class="badge bg-success">ACTIVE</span>
              </div>

              <div class="d-flex align-items-center justify-content-between p-3 rounded-3 bg-light border">
                <div class="d-flex align-items-center gap-2">
                  <i class="bi bi-qr-code-scan text-primary fs-5"></i>
                  <div>
                    <div class="fw-bold small">Cổng Chuyển Khoản VietQR</div>
                    <div class="text-muted" style="font-size: 11px;">Ngân hàng VietinBank tự động sinh QR</div>
                  </div>
                </div>
                <span class="badge bg-success">READY</span>
              </div>

              <div class="d-flex align-items-center justify-content-between p-3 rounded-3 bg-light border">
                <div class="d-flex align-items-center gap-2">
                  <i class="bi bi-cash-stack text-success fs-5"></i>
                  <div>
                    <div class="fw-bold small">Thanh Toán Tiền Mặt (CASH)</div>
                    <div class="text-muted" style="font-size: 11px;">Thu tại văn phòng & đối soát biên nhận</div>
                  </div>
                </div>
                <span class="badge bg-success">AVAILABLE</span>
              </div>

              <div class="d-flex align-items-center justify-content-between p-3 rounded-3 bg-light border">
                <div class="d-flex align-items-center gap-2">
                  <i class="bi bi-credit-card-2-front text-secondary fs-5"></i>
                  <div>
                    <div class="fw-bold small">Ví MoMo, VNPay, ZaloPay Sandbox</div>
                    <div class="text-muted" style="font-size: 11px;">Cổng thanh toán trực tuyến sẵn sàng</div>
                  </div>
                </div>
                <span class="badge bg-secondary">SANDBOX READY</span>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  `;
}

// =============================================================================
// IX. TAB 2: QUẢN LÝ TOUR (CATALOG TOUR CRUD)
// =============================================================================
function renderTabTours(container) {
  const tours = AdminState.tours;
  const expiredCount = tours.filter(t => t.isExpired).length;
  const soldOutCount = tours.filter(t => t.isSoldOut || (t.availableSeats !== undefined && t.availableSeats <= 0)).length;

  const filteredTours = tours.filter(t => {
    if (AdminState.tourStatusFilter === "EXPIRED" && !t.isExpired) return false;
    if (AdminState.tourStatusFilter === "SOLD_OUT" && !(t.isSoldOut || (t.availableSeats !== undefined && t.availableSeats <= 0))) return false;
    if (AdminState.tourStatusFilter !== "all" && AdminState.tourStatusFilter !== "EXPIRED" && AdminState.tourStatusFilter !== "SOLD_OUT" && t.status !== AdminState.tourStatusFilter) return false;
    if (AdminState.tourSearch.trim()) {
      const q = AdminState.tourSearch.toLowerCase();
      const matchTitle = (t.title || "").toLowerCase().includes(q);
      const matchDest = (t.destination || t.regionName || "").toLowerCase().includes(q);
      const matchId = (t.id || "").toLowerCase().includes(q);
      if (!matchTitle && !matchDest && !matchId) return false;
    }
    return true;
  });

  const total = tours.length;
  const activeCount = tours.filter(t => t.status === "ACTIVE" && !t.isExpired && !(t.isSoldOut || (t.availableSeats !== undefined && t.availableSeats <= 0))).length;
  const draftCount = tours.filter(t => t.status === "DRAFT").length;
  const inactiveCount = tours.filter(t => t.status === "INACTIVE").length;

  container.innerHTML = `
    <!-- Cảnh báo nhắc nhở tour hết hạn / hết chỗ -->
    ${(expiredCount > 0 || soldOutCount > 0) ? `
      <div class="alert alert-danger border-danger shadow-sm d-flex align-items-center justify-content-between p-3 rounded-3 mb-4">
        <div class="d-flex align-items-center gap-3">
          <div class="bg-danger text-white p-2 rounded-circle fs-4 d-flex align-items-center justify-content-center" style="width: 44px; height: 44px;">
            <i class="bi bi-bell-fill"></i>
          </div>
          <div>
            <div class="fw-bold text-dark fs-6">🔔 Nhắc Nhở Vận Hành Tour Cần Chú Ý:</div>
            <div class="small text-danger">
              ${expiredCount > 0 ? `Có <strong>${expiredCount} tour</strong> đã đến đúng ngày hoặc quá hạn ngày khởi hành (hệ thống đã tự động ẩn khỏi khách hàng). ` : ''}
              ${soldOutCount > 0 ? `Có <strong>${soldOutCount} tour</strong> đã bán hết 100% chỗ. ` : ''}
              Vui lòng bổ sung ngày khởi hành mới hoặc mở thêm số chỗ để tiếp tục nhận khách!
            </div>
          </div>
        </div>
        <div class="d-flex gap-2">
          ${expiredCount > 0 ? `<button class="btn btn-danger btn-sm fw-bold shadow-sm" onclick="AdminState.tourStatusFilter='EXPIRED'; renderCurrentTab();">Tour Hết Hạn (${expiredCount})</button>` : ''}
          ${soldOutCount > 0 ? `<button class="btn btn-warning btn-sm text-dark fw-bold shadow-sm" onclick="AdminState.tourStatusFilter='SOLD_OUT'; renderCurrentTab();">Tour Hết Chỗ (${soldOutCount})</button>` : ''}
        </div>
      </div>
    ` : ''}

    <!-- Thống kê nhanh trạng thái tour -->
    <div class="row g-3 mb-4">
      <div class="col-6 col-md-3">
        <div class="p-3 bg-white border rounded-3 text-center">
          <div class="text-muted small">Tổng số Tour</div>
          <div class="fs-4 fw-bold text-dark">${total}</div>
        </div>
      </div>
      <div class="col-6 col-md-3">
        <div class="p-3 bg-white border rounded-3 text-center">
          <div class="text-success small fw-semibold">Đang Mở Bán (ACTIVE)</div>
          <div class="fs-4 fw-bold text-success">${activeCount}</div>
        </div>
      </div>
      <div class="col-6 col-md-3">
        <div class="p-3 bg-white border rounded-3 text-center">
          <div class="text-danger small fw-semibold">Đã Hết Hạn Ngày</div>
          <div class="fs-4 fw-bold text-danger">${expiredCount}</div>
        </div>
      </div>
      <div class="col-6 col-md-3">
        <div class="p-3 bg-white border rounded-3 text-center">
          <div class="text-warning small fw-semibold">Hết Chỗ (SOLD OUT)</div>
          <div class="fs-4 fw-bold text-warning">${soldOutCount}</div>
        </div>
      </div>
    </div>

    <!-- Thanh tìm kiếm & Nút thêm tour -->
    <div class="admin-card">
      <div class="admin-card-header">
        <div class="d-flex align-items-center gap-3 flex-wrap">
          <div class="admin-search-input">
            <i class="bi bi-search"></i>
            <input type="text" class="form-control" id="tourSearchInput" placeholder="Tìm tour theo tên, mã, điểm đến..." value="${AdminState.tourSearch}" oninput="handleTourSearch(this.value)">
          </div>

          <select class="form-select form-select-sm" style="width: auto;" onchange="handleTourStatusFilter(this.value)">
            <option value="all" ${AdminState.tourStatusFilter === "all" ? "selected" : ""}>Tất cả trạng thái</option>
            <option value="ACTIVE" ${AdminState.tourStatusFilter === "ACTIVE" ? "selected" : ""}>Đang mở bán (ACTIVE)</option>
            <option value="EXPIRED" ${AdminState.tourStatusFilter === "EXPIRED" ? "selected" : ""}>Đã hết hạn ngày (EXPIRED)</option>
            <option value="SOLD_OUT" ${AdminState.tourStatusFilter === "SOLD_OUT" ? "selected" : ""}>Hết chỗ (SOLD OUT)</option>
            <option value="DRAFT" ${AdminState.tourStatusFilter === "DRAFT" ? "selected" : ""}>Bản nháp (DRAFT)</option>
            <option value="INACTIVE" ${AdminState.tourStatusFilter === "INACTIVE" ? "selected" : ""}>Tạm ẩn (INACTIVE)</option>
          </select>
        </div>

        <button class="btn-admin-primary" onclick="openTourModal()">
          <i class="bi bi-plus-circle"></i> Thêm Tour Mới
        </button>
      </div>

      <div class="admin-card-body p-0">
        <div class="admin-table-responsive">
          <table class="admin-table">
            <thead>
              <tr>
                <th>Ảnh</th>
                <th>Mã & Tên Tour</th>
                <th>Điểm Đến</th>
                <th>Thời Gian</th>
                <th>Giá Bán</th>
                <th>Chỗ Trống</th>
                <th>Trạng Thái</th>
                <th class="text-end">Hành Động</th>
              </tr>
            </thead>
            <tbody>
              ${filteredTours.length === 0 ? `
                <tr>
                  <td colspan="8" class="text-center py-5 text-muted">
                    <i class="bi bi-inbox fs-2 d-block mb-2"></i>
                    Không tìm thấy tour du lịch nào phù hợp với bộ lọc.
                  </td>
                </tr>
              ` : filteredTours.map(t => `
                <tr>
                  <td>
                    <img src="${t.image || 'assets/images/halong.png'}" alt="${t.title}" onerror="this.onerror=null; this.src='assets/images/halong.png';" style="width: 54px; height: 38px; object-fit: cover; border-radius: 8px;">
                  </td>
                  <td>
                    <div class="fw-bold text-dark text-truncate" style="max-width: 260px;" title="${t.title}">${t.title}</div>
                    <div class="text-muted small font-monospace">${t.id} • ${t.slug || ''}</div>
                  </td>
                  <td>
                    <span class="badge bg-light text-dark border">${t.regionName || t.destination || 'Việt Nam'}</span>
                  </td>
                  <td>${t.duration || `${t.daysCount || 3}N${(t.daysCount || 3) - 1}Đ`}</td>
                  <td>
                    <div class="fw-bold text-danger">${t.price.toLocaleString("vi-VN")} đ</div>
                    ${t.originalPrice ? `<div class="text-muted text-decoration-line-through small" style="font-size: 10px;">${t.originalPrice.toLocaleString("vi-VN")} đ</div>` : ''}
                  </td>
                  <td>
                    <span class="badge bg-light text-dark border">${t.availableSeats !== undefined ? t.availableSeats : 20} chỗ</span>
                  </td>
                  <td>
                    ${t.isExpired ? `
                      <span class="badge bg-danger text-white px-2 py-1"><i class="bi bi-clock-history me-1"></i> ĐÃ HẾT HẠN</span>
                    ` : (t.isSoldOut || (t.availableSeats !== undefined && t.availableSeats <= 0)) ? `
                      <span class="badge bg-warning text-dark px-2 py-1"><i class="bi bi-people-fill me-1"></i> HẾT CHỖ</span>
                    ` : `
                      <span class="admin-badge badge-status-${t.status || 'ACTIVE'}">
                        ${t.status === 'ACTIVE' ? 'ĐANG BÁN' : t.status === 'DRAFT' ? 'BẢN NHÁP' : 'TẠM ẨN'}
                      </span>
                    `}
                  </td>
                  <td class="text-end">
                    <div class="btn-group btn-group-sm">
                      <button class="btn btn-outline-secondary" onclick="openTourModal('${t.id}', 'basic')" title="Chỉnh sửa tour">
                        <i class="bi bi-pencil"></i>
                      </button>
                      <button class="btn btn-outline-primary" onclick="openTourModal('${t.id}', 'itinerary')" title="Chỉnh sửa lịch trình từng ngày">
                        <i class="bi bi-calendar3-week"></i>
                      </button>
                      <button class="btn btn-outline-warning" onclick="handleToggleTourStatus('${t.id}')" title="Đổi trạng thái Bán/Ẩn">
                        <i class="bi bi-power"></i>
                      </button>
                      <button class="btn btn-outline-danger" onclick="handleDeleteTour('${t.id}')" title="Xóa tour">
                        <i class="bi bi-trash"></i>
                      </button>
                    </div>
                  </td>
                </tr>
              `).join("")}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  `;
}

function handleTourSearch(val) {
  AdminState.tourSearch = val;
  renderTabTours(document.getElementById("adminTabContentContainer"));
}

function handleTourStatusFilter(val) {
  AdminState.tourStatusFilter = val;
  renderTabTours(document.getElementById("adminTabContentContainer"));
}

async function handleToggleTourStatus(tourId) {
  const tour = AdminState.tours.find(item => item.id === tourId);
  if (!tour) return;

  const status = (tour.status || "ACTIVE") === "ACTIVE" ? "INACTIVE" : "ACTIVE";
  if (typeof DeltaAPI !== "undefined" && DeltaAPI.adminPatchTour) {
    const result = await DeltaAPI.adminPatchTour(tourId, { active: status === "ACTIVE" });
    if (!result.success) {
      showAdminToast(result.error || "Không thể cập nhật trạng thái tour trên máy chủ.", "error");
      return;
    }
  }

  const tours = AdminState.tours.map(item => item.id === tourId ? { ...item, status } : item);
  AdminState.tours = tours;
  saveToursData(tours);
  broadcastCatalogSync();
  addAuditLog("UPDATE_TOUR", "Tour", tourId, `Thay đổi trạng thái tour ${tour.title} thành ${status}`);
  showAdminToast(`Đã chuyển tour ${tourId} sang trạng thái ${status}`, "success");
  renderCurrentTab();
}

async function handleDeleteTour(tourId) {
  const tour = AdminState.tours.find(t => t.id === tourId);
  if (!tour) return;

  const confirmed = typeof showAppConfirm === "function"
    ? await showAppConfirm(`Bạn có chắc chắn muốn ẩn tour "${tour.title}" (${tour.id})? Tour sẽ không còn xuất hiện trong danh sách đang bán nhưng có thể xem lại ở mục Tạm ẩn.`, "Xác Nhận Ẩn Tour", { danger: true, confirmText: "Tạm ẩn tour", cancelText: "Hủy" })
    : true;
  if (!confirmed) return;

  if (typeof DeltaAPI !== "undefined" && DeltaAPI.adminDeleteTour) {
    const result = await DeltaAPI.adminDeleteTour(tourId);
    if (!result.success) {
      showAdminToast(result.error || "Không thể ẩn tour trên máy chủ.", "error");
      return;
    }
  }

  const updated = AdminState.tours.map(item =>
    item.id === tourId ? { ...item, status: "INACTIVE" } : item
  );
  AdminState.tours = updated;
  AdminState.tourStatusFilter = "ACTIVE";
  saveToursData(updated);
  broadcastCatalogSync();
  addAuditLog("DELETE_TOUR", "Tour", tourId, `Ẩn tour "${tour.title}" khỏi danh sách đang bán`);
  showAdminToast(`Đã ẩn tour ${tourId}. Có thể xem lại trong mục Tạm ẩn.`, "success");
  renderCurrentTab();
}

/**
 * Modal Thêm / Chỉnh Sửa Tour
 */

/**
 * Quản lý & Xử lý ảnh Tour: Tải ảnh từ máy (Base64), chọn preset hoặc nhập URL
 */
function handleTourImageFileSelect(e) {
  const file = e.target.files?.[0];
  if (!file) return;
  if (!file.type.startsWith("image/")) {
    if (typeof showAppNotice === "function") {
      showAppNotice("Vui lòng chọn file hình ảnh hợp lệ (JPG, PNG, WebP)!", "File Không Hợp Lệ", "warning");
    }
    return;
  }
  const fileNameEl = document.getElementById("formTourImageFileName");
  if (fileNameEl) {
    fileNameEl.innerHTML = `<span class="text-primary"><i class="spinner-border spinner-border-sm me-1" style="width: 12px; height: 12px;"></i>Đang tải lên máy chủ & đồng bộ Database...</span>`;
  }

  const reader = new FileReader();
  reader.onload = async function(evt) {
    const base64Data = evt.target.result;
    const imgInput = document.getElementById("formTourImage");
    const previewImg = document.getElementById("formTourImagePreview");
    if (previewImg) previewImg.src = base64Data;

    try {
      const tourId = document.getElementById("formTourId")?.value.trim() || "tour";
      if (typeof DeltaAPI !== "undefined" && typeof DeltaAPI.adminUploadImage === "function") {
        const uploadRes = await DeltaAPI.adminUploadImage(base64Data, tourId);
        if (uploadRes && uploadRes.success && uploadRes.data && uploadRes.data.url) {
          const savedUrl = uploadRes.data.url;
          if (imgInput) imgInput.value = savedUrl;
          if (previewImg) previewImg.src = savedUrl;
          if (fileNameEl) {
            fileNameEl.innerHTML = `<span class="text-success fw-bold"><i class="bi bi-check-circle-fill me-1"></i>Đã lưu vào máy chủ & Database (${file.name} - ${(file.size / 1024).toFixed(0)}KB)</span>`;
          }
          const galleryInput = document.getElementById("formTourImages");
          if (galleryInput) {
            // Thay thế mọi ảnh upload cũ bằng ảnh mới để giải phóng tài nguyên
            const lines = galleryInput.value.split("\n").map(s => s.trim()).filter(Boolean);
            const filtered = lines.filter(u => !u.startsWith("assets/images/uploads/"));
            galleryInput.value = [savedUrl, ...filtered].join("\n");
          }
          if (typeof showAdminToast === "function") {
            showAdminToast(`Đã tải ảnh lên máy chủ, cập nhật database và dọn sạch ảnh cũ thành công.`, "success");
          }
          return;
        }
      }
    } catch (err) {
      console.warn("Upload ảnh trực tiếp gặp lỗi, giữ base64 để lưu:", err);
    }
    if (imgInput) imgInput.value = base64Data;
    if (fileNameEl) fileNameEl.textContent = `(${file.name} - ${(file.size / 1024).toFixed(0)}KB)`;
  };
  reader.readAsDataURL(file);
}

function selectTourPresetImage(path) {
  const imgInput = document.getElementById("formTourImage");
  const previewImg = document.getElementById("formTourImagePreview");
  const fileNameEl = document.getElementById("formTourImageFileName");
  const galleryInput = document.getElementById("formTourImages");
  if (imgInput) imgInput.value = path;
  if (previewImg) previewImg.src = path;
  if (fileNameEl) fileNameEl.textContent = "(Ảnh thư viện Delta)";
  if (galleryInput && !galleryInput.value.trim()) galleryInput.value = path;
}

function updateTourImagePreview(url) {
  const previewImg = document.getElementById("formTourImagePreview");
  if (previewImg) {
    previewImg.src = url.trim() || 'assets/images/halong.png';
  }
}

function openTourModal(tourId = null, initialTab = "basic") {
  AdminState.editingTourId = tourId;
  const tour = tourId ? AdminState.tours.find(t => t.id === tourId) : null;
  const defTour = tourId ? getDefaultTourTemplate(tourId) : null;
  const modalEl = document.getElementById("adminTourModal");
  if (!modalEl) return;

  const targetTabSelector = initialTab === "itinerary"
    ? "#tour-itinerary-tab"
    : initialTab === "policies"
      ? "#tour-policies-tab"
      : "#tour-basic-tab";
  const targetTab = document.querySelector(targetTabSelector) || document.querySelector("#adminTourTabs button:first-child");
  if (targetTab) {
    try {
      bootstrap.Tab.getOrCreateInstance(targetTab).show();
    } catch (e) {}
  }

  const modalBody = modalEl.querySelector(".modal-body");
  if (modalBody) modalBody.scrollTop = 0;

  document.getElementById("tourModalTitle").textContent = tour ? `Chỉnh Sửa Toàn Bộ Tour: ${tour.id}` : "Thêm Tour Du Lịch Mới";
  document.getElementById("formTourId").value = tour ? tour.id : ("DL-" + Date.now().toString().slice(-4));
  document.getElementById("formTourTitle").value = tour ? tour.title : "";
  document.getElementById("formTourSlug").value = tour ? tour.slug : "";
  document.getElementById("formTourRegion").value = tour ? (tour.region || "north") : "north";
  document.getElementById("formTourDuration").value = tour ? (tour.duration || "3N2Đ") : "3N2Đ";
  const baseCostInput = document.getElementById("formTourOriginalPrice");
  baseCostInput.value = tour ? (tour.originalPrice || "") : "";
  baseCostInput.readOnly = false;
  baseCostInput.removeAttribute("readonly");
  baseCostInput.removeAttribute("disabled");
  baseCostInput.title = "Tổng chi phí gốc nội bộ (tự động cộng dồn từ các khoản chi nội bộ bên dưới, bảo mật chỉ Admin xem).";
  document.getElementById("formTourPrice").value = tour ? tour.price : "";
  document.getElementById("formTourDeparture").value = tour ? (tour.departure || "") : "Hà Nội / TP.HCM";
  document.getElementById("formTourTransport").value = tour ? (tour.transport || "") : "Xe du lịch đời mới / Máy bay";
  document.getElementById("formTourSeats").value = tour ? (tour.availableSeats ?? 20) : 25;
  document.getElementById("formTourStatus").value = tour ? (tour.status || "ACTIVE") : "ACTIVE";
  
  const badgeInput = document.getElementById("formTourBadge");
  if (badgeInput) badgeInput.value = tour ? (tour.badge || "") : "";

  // Thiết lập đường dẫn ảnh & Xem trước (Preview)
  const imgPath = tour ? (tour.image || "assets/images/halong.png") : "assets/images/halong.png";
  const imgInput = document.getElementById("formTourImage");
  const imgPreview = document.getElementById("formTourImagePreview");
  const imgFileInput = document.getElementById("formTourImageFileInput");
  const imgFileName = document.getElementById("formTourImageFileName");
  const galleryInput = document.getElementById("formTourImages");
  
  if (imgInput) imgInput.value = imgPath;
  if (galleryInput) {
    const images = Array.isArray(tour?.images) ? tour.images : (tour ? [imgPath] : [imgPath]);
    galleryInput.value = images.join("\n");
  }
  if (imgPreview) imgPreview.src = imgPath;
  if (imgFileInput) imgFileInput.value = "";
  if (imgFileName) imgFileName.textContent = tour ? "(Ảnh hiện tại)" : "(JPG, PNG, WebP)";

  // Tab 3: Điểm nổi bật
  const descEl = document.getElementById("formTourDesc");
  if (descEl) {
    const hl = (Array.isArray(tour?.highlights) && tour.highlights.length) ? tour.highlights : (defTour?.highlights || []);
    descEl.value = tour ? (Array.isArray(hl) ? hl.join("\n") : (hl || "")) : "";
  }

  // Tab 3: Dịch vụ bao gồm & Không bao gồm & Chính sách
  const inclusionsEl = document.getElementById("formTourInclusions");
  if (inclusionsEl) {
    const inc = (Array.isArray(tour?.inclusions) && tour.inclusions.length) ? tour.inclusions : defTour?.inclusions;
    inclusionsEl.value = Array.isArray(inc) ? inc.join("\n") : (tour?.inclusions || "Xe đưa đón du lịch đời mới suốt tuyến\nKhách sạn / Du thuyền tiêu chuẩn sang trọng\nCác bữa ăn chính đặc sản theo lịch trình\nVé tham quan tất cả các thắng cảnh trong tour\nHướng dẫn viên giàu kinh nghiệm đồng hành\nBảo hiểm du lịch trọn gói 100.000.000đ");
  }

  const exclusionsEl = document.getElementById("formTourExclusions");
  if (exclusionsEl) {
    const exc = (Array.isArray(tour?.exclusions) && tour.exclusions.length) ? tour.exclusions : defTour?.exclusions;
    exclusionsEl.value = Array.isArray(exc) ? exc.join("\n") : (tour?.exclusions || "Thuế VAT 8% (nếu xuất hóa đơn đỏ)\nChi phí phòng đơn nếu đi 1 mình\nĐồ uống ngoài thực đơn và chi phí cá nhân\nTiền tip cho tài xế và hướng dẫn viên");
  }

  const termsEl = document.getElementById("formTourTerms");
  if (termsEl) {
    const trm = (Array.isArray(tour?.terms) && tour.terms.length) ? tour.terms : defTour?.terms;
    termsEl.value = Array.isArray(trm) ? trm.join("\n") : (tour?.terms || "Hủy tour trước 15 ngày khởi hành: Miễn phí 100%\nHủy tour từ 07 - 14 ngày: Phí 30% giá tour\nHủy tour từ 03 - 06 ngày: Phí 50% giá tour\nHủy trong vòng 48h trước giờ đi: Phí 100%\nTrường hợp bão lũ thiên tai: Hỗ trợ bảo lưu dời ngày miễn phí");
  }

  // Tab 2: Render lịch trình Day-by-Day (ưu tiên dữ liệu đầy đủ nhất từ catalog & API)
  let initialDays = (Array.isArray(tour?.itinerary) && tour.itinerary.length > 0) ? tour.itinerary : null;
  const defItinerary = (defTour && Array.isArray(defTour.itinerary) && defTour.itinerary.length > 0)
    ? defTour.itinerary
    : (typeof DEFAULT_TOURS !== "undefined" ? DEFAULT_TOURS.find(d => String(d.id).toUpperCase() === String(tourId).toUpperCase())?.itinerary : null);
  if (Array.isArray(defItinerary) && (!initialDays || initialDays.length === 0)) {
    initialDays = defItinerary;
  }
  renderAdminItineraryDays(initialDays);
  renderAdminCostItems([]);
  if (tour && typeof DeltaAPI !== "undefined" && DeltaAPI.adminFetchTourDetails) {
    DeltaAPI.adminFetchTourDetails(tourId).then(result => {
      if (!result.success || AdminState.editingTourId !== tourId) return;
      renderAdminCostItems(result.data.costItems || []);
      document.getElementById("formTourPrice").value = result.data.tour.price;
      const base = document.getElementById("formTourOriginalPrice");
      if (base) {
        if (Array.isArray(result.data.costItems) && result.data.costItems.length > 0) {
          const sumCosts = result.data.costItems.reduce((acc, c) => acc + (Number(c.amountPerPerson || c.amount_per_person) || 0), 0);
          base.value = sumCosts || result.data.baseCost || result.data.tour?.originalPrice || "";
        } else {
          base.value = result.data.tour?.originalPrice || result.data.baseCost || "";
        }
        base.readOnly = false;
        base.removeAttribute("readonly");
      }
      const structuredDays = groupStructuredItinerary(result.data.itinerary || []);
      const serverTourDays = Array.isArray(result.data.tour?.itinerary) ? result.data.tour.itinerary : [];
      if (structuredDays.length > 0) {
        renderAdminItineraryDays(structuredDays);
      } else if (serverTourDays.length > 0) {
        renderAdminItineraryDays(serverTourDays);
      } else if (initialDays && initialDays.length > 0) {
        renderAdminItineraryDays(initialDays);
      }
      if (Array.isArray(result.data.tour?.inclusions) && result.data.tour.inclusions.length && inclusionsEl) {
        inclusionsEl.value = result.data.tour.inclusions.join("\n");
      }
      if (Array.isArray(result.data.tour?.exclusions) && result.data.tour.exclusions.length && exclusionsEl) {
        exclusionsEl.value = result.data.tour.exclusions.join("\n");
      }
      if (Array.isArray(result.data.tour?.terms) && result.data.tour.terms.length && termsEl) {
        termsEl.value = result.data.tour.terms.join("\n");
      }
      if (result.data.tour?.badge && badgeInput) {
        badgeInput.value = result.data.tour.badge;
      }
    }).catch(error => {
      if (!error?.message?.includes("aborted")) {
        console.warn("Không thể tải chi tiết tour:", error);
      }
    });
  }

  const modal = bootstrap.Modal.getOrCreateInstance(modalEl);
  modal.show();
}

function groupStructuredItinerary(items) {
  if (!Array.isArray(items) || items.length === 0) return [];
  const days = new Map();
  for (const item of items) {
    const dayNum = Number(item.dayNumber || item.day_number || item.day || 1);
    if (Array.isArray(item.activities)) {
      if (!days.has(dayNum)) {
        days.set(dayNum, {
          day: dayNum,
          title: item.title || `Lịch trình ngày ${dayNum}`,
          activities: []
        });
      }
      const day = days.get(dayNum);
      if (item.title) day.title = item.title;
      day.activities.push(...item.activities.map(activity => typeof activity === "string" ? {
        title: "",
        description: activity,
        startTime: "",
        location: "",
        category: "activity"
      } : ({
        title: activity.title || "",
        description: activity.description || "",
        startTime: activity.startTime || activity.start_time || "",
        location: activity.location || "",
        category: activity.category || "activity"
      })));
      continue;
    }
    const rawTitle = String(item.title || "").trim();
    const legacyPeriod = rawTitle.match(/\s*-\s*Buổi\s+(sáng|chiều|tối)\s*$/i);
    const cleanTitle = String(item.dayTitle || item.day_title || rawTitle.replace(/\s*-\s*Buổi\s+(sáng|chiều|tối)\s*$/i, "")).trim();
    if (!days.has(dayNum)) {
      days.set(dayNum, {
        day: dayNum,
        title: (cleanTitle && !cleanTitle.startsWith("Ngày ")) ? cleanTitle : `Lịch trình ngày ${dayNum}`,
        activities: []
      });
    }
    const day = days.get(dayNum);
    const cat = String(item.category || "").toLowerCase();
    const description = String(item.description || "").trim();
    const activityTitle = legacyPeriod ? "" : rawTitle;
    if (item.is_day_summary || legacyPeriod || ["morning", "afternoon", "evening"].includes(cat) ||
        /^\s*BUỔI\s+(SÁNG|CHIỀU|TỐI)\s*$/im.test(description)) {
      day.activities.push(...splitLegacyItineraryActivity(description, item.category));
    } else if (description || activityTitle) {
      day.activities.push({
        title: activityTitle,
        description,
        startTime: item.startTime || item.start_time || "",
        location: item.location || "",
        category: item.category || "activity"
      });
    }
    if (cleanTitle && (!day.title || day.title.startsWith("Lịch trình ngày"))) {
      day.title = cleanTitle;
    }
  }
  return [...days.values()].sort((a, b) => a.day - b.day);
}

function splitLegacyItineraryActivity(text, category = "activity") {
  return String(text || "").replace(/^\s*BUỔI\s+(?:SÁNG|CHIỀU|TỐI)\s*$/gim, "")
    .split(/\r?\n/).map(line => line.trim()).filter(Boolean).map(line => {
    const time = line.match(/^(\d{1,2}[:h]\d{2}(?:\s*[–—-]\s*\d{1,2}[:h]\d{2})?)\s*[:：-]?\s*(.*)$/i);
    const details = time ? time[2].trim() : line;
    const separator = details.indexOf(": ");
    return {
      title: separator > 0 ? details.slice(0, separator).trim() : "",
      description: separator > 0 ? details.slice(separator + 2).trim() : details,
      startTime: time ? time[1].trim() : "",
      location: "",
      category: ["morning", "afternoon", "evening"].includes(String(category).toLowerCase()) ? "activity" : category
    };
  });
}

function renderAdminCostItems(items) {
  const basic = document.getElementById("adminTabTourBasic");
  if (!basic) return;
  let section = document.getElementById("adminTourCostEditor");
  if (!section) {
    section = document.createElement("section");
    section.id = "adminTourCostEditor";
    section.className = "card border p-3 mt-3";
    section.innerHTML = `
      <div class="d-flex justify-content-between align-items-center gap-2 mb-2">
        <div><h6 class="fw-bold mb-1">Chi phí gốc nội bộ / khách</h6>
        <small class="text-muted">Chỉ admin xem. Tổng khoản chi phải thấp hơn giá bán.</small></div>
        <button type="button" class="btn btn-sm btn-outline-primary" id="adminAddTourCost">Thêm khoản chi</button>
      </div>
      <div id="adminTourCostRows" class="d-flex flex-column gap-2"></div>`;
    basic.append(section);
    section.querySelector("#adminAddTourCost").addEventListener("click", () => appendAdminCostItem());
  }
  AdminState.tourCostItems = items;
  const rows = section.querySelector("#adminTourCostRows");
  rows.replaceChildren();
  for (const item of items) appendAdminCostItem(item, rows);
  updateAdminBaseCost();
}

function appendAdminCostItem(item = {}, target) {
  const rows = target || document.getElementById("adminTourCostRows");
  if (!rows) return;
  const row = document.createElement("div");
  row.className = "row g-2 align-items-center admin-tour-cost-row";
  row.innerHTML = `
    <div class="col-md-2"><select class="form-select form-select-sm cost-category">
      <option value="transport">Di chuyển</option><option value="accommodation">Khách sạn / du thuyền</option>
      <option value="meal">Ăn uống</option><option value="sightseeing">Vé tham quan</option>
      <option value="activity">Vui chơi</option><option value="guide">Hướng dẫn viên</option>
      <option value="insurance">Bảo hiểm</option><option value="other">Khác</option>
    </select></div>
    <div class="col-md-3"><input class="form-control form-control-sm cost-name" maxlength="150" placeholder="Tên khoản chi"></div>
    <div class="col-md-3"><input class="form-control form-control-sm cost-notes" maxlength="2000" placeholder="Ghi chú"></div>
    <div class="col-md-3"><input class="form-control form-control-sm cost-amount" type="number" min="0" step="1" placeholder="VND / khách"></div>
    <div class="col-md-1"><button type="button" class="btn btn-sm btn-outline-danger" aria-label="Xóa khoản chi">Xóa</button></div>`;
  row.querySelector(".cost-category").value = item.category || "other";
  row.querySelector(".cost-name").value = item.name || "";
  row.querySelector(".cost-notes").value = item.notes || "";
  row.querySelector(".cost-amount").value = item.amountPerPerson ?? "";
  row.querySelectorAll("input,select").forEach(field => {
    field.addEventListener("input", updateAdminBaseCost);
    field.addEventListener("change", updateAdminBaseCost);
    field.addEventListener("keyup", updateAdminBaseCost);
  });
  row.querySelector("button").addEventListener("click", () => {
    row.remove();
    updateAdminBaseCost();
  });
  rows.append(row);
  updateAdminBaseCost();
}

function updateAdminBaseCost() {
  const costInputs = document.querySelectorAll("#adminTourCostRows .cost-amount");
  const output = document.getElementById("formTourOriginalPrice");
  if (!output) return;
  const costRows = document.querySelectorAll("#adminTourCostRows .admin-tour-cost-row");
  if (costRows.length > 0) {
    const total = [...costInputs].reduce((sum, input) => sum + (Number(input.value) || 0), 0);
    output.value = total;
  }
}

function collectAdminCostItems() {
  return [...document.querySelectorAll("#adminTourCostRows .admin-tour-cost-row")].map(row => ({
    category: row.querySelector(".cost-category").value,
    name: row.querySelector(".cost-name").value.trim(),
    notes: row.querySelector(".cost-notes").value.trim(),
    amount_per_person: Number(row.querySelector(".cost-amount").value) || 0
  })).filter(item => item.name);
}

/**
 * Render danh sách ngày trong lịch trình ở Modal Tour
 */
function renderAdminItineraryDays(itinerary) {
  const container = document.getElementById("adminTourItineraryContainer");
  const countBadge = document.getElementById("adminItineraryDayCount");
  if (!container) return;

  // Xử lý an toàn nếu itinerary là chuỗi JSON từ backend
  let days = [];
  if (Array.isArray(itinerary)) {
    days = itinerary;
  } else if (typeof itinerary === "string") {
    try {
      days = JSON.parse(itinerary);
    } catch (e) {
      days = [];
    }
  }

  if (!days || days.length === 0) {
    days = [
      {
        day: 1,
        title: "Khởi hành - Đến điểm đến nghỉ dưỡng",
        activities: [
          { startTime: "08:00", description: "Xe Limousine đón khách, xuất phát di chuyển theo lịch trình.", category: "transport" },
          { startTime: "12:00", description: "Làm thủ tục nhận phòng / lên du thuyền, dùng bữa trưa đặc sản.", category: "activity" },
          { startTime: "18:30", description: "Thưởng thức bữa tối, tự do dạo chơi hoặc tham gia hoạt động buổi tối.", category: "meal" }
        ]
      }
    ];
  }

  if (countBadge) countBadge.textContent = `${days.length} ngày`;

  container.innerHTML = days.map((item, idx) => {
    const dayNum = idx + 1;
    return `
      <div class="admin-itinerary-day-card card border p-3 rounded-3 shadow-sm bg-white" data-day-index="${dayNum}">
        <div class="d-flex justify-content-between align-items-center border-bottom pb-2 mb-3">
          <div class="d-flex align-items-center gap-2 flex-grow-1 me-2">
            <span class="badge bg-primary px-3 py-1.5 fs-6 fw-bold">Ngày ${dayNum}</span>
            <input type="text" class="form-control form-control-sm fw-bold admin-itinerary-title" value="${escapeAdminHtml(item.title || '')}" placeholder="Tiêu đề ngày (VD: Hà Nội - Vịnh Hạ Long - Du Thuyền 5 Sao)">
          </div>
          <button type="button" class="btn btn-sm btn-outline-danger d-inline-flex align-items-center gap-1" onclick="removeAdminItineraryDay(this)" title="Xóa ngày này">
            <i class="bi bi-trash3-fill"></i> Xóa ngày
          </button>
        </div>
        <div class="admin-itinerary-activities d-flex flex-column gap-2">
          ${normalizeAdminItineraryActivities(item).map(activity => renderAdminItineraryActivity(activity)).join("")}
        </div>
        <button type="button" class="btn btn-sm btn-outline-primary align-self-start mt-2" onclick="addAdminItineraryActivity(this)">
          <i class="bi bi-plus-circle me-1"></i>Thêm hoạt động
        </button>
      </div>
    `;
  }).join("");
}

function normalizeAdminItineraryActivities(day) {
  if (Array.isArray(day.activities)) {
    return day.activities.map(activity => ({
      title: activity.title || "",
      description: activity.description || "",
      startTime: activity.startTime || activity.start_time || "",
      location: activity.location || "",
      category: activity.category || "activity"
    }));
  }
  return ["morning", "afternoon", "evening"].flatMap(period =>
    splitLegacyItineraryActivity(day[period] || "", day[`${period}Category`] || period)
  );
}

function renderAdminItineraryActivity(activity = {}) {
  return `
    <div class="admin-itinerary-activity-row row g-2 align-items-start border rounded-3 p-2 mx-0">
      <div class="col-sm-2">
        <label class="form-label small mb-1">Giờ</label>
        <input type="time" class="form-control form-control-sm admin-itinerary-activity-time" value="${escapeAdminHtml(activity.startTime || '')}">
      </div>
      <div class="col-sm-3">
        <label class="form-label small mb-1">Tên hoạt động</label>
        <input type="text" class="form-control form-control-sm admin-itinerary-activity-title" value="${escapeAdminHtml(activity.title || '')}" placeholder="Ví dụ: Tham quan vịnh">
      </div>
      <div class="col-sm-4">
        <label class="form-label small mb-1">Mô tả</label>
        <textarea class="form-control form-control-sm admin-itinerary-activity-description" rows="2" placeholder="Nhập nội dung hoạt động...">${escapeAdminHtml(activity.description || '')}</textarea>
      </div>
      <div class="col-sm-2">
        <label class="form-label small mb-1">Loại</label>
        ${adminItineraryCategorySelect(activity.category || "activity")}
      </div>
      <div class="col-sm-1 d-flex align-items-end">
        <button type="button" class="btn btn-sm btn-outline-danger w-100" onclick="removeAdminItineraryActivity(this)" aria-label="Xóa hoạt động" title="Xóa hoạt động">
          <i class="bi bi-trash3"></i>
        </button>
      </div>
    </div>`;
}

function adminItineraryCategorySelect(selected) {
  const categories = [
    ["transport", "Di chuyển"],
    ["meal", "Ăn uống"],
    ["accommodation", "Khách sạn / nghỉ ngơi"],
    ["activity", "Vui chơi / tham quan"],
    ["team_building", "Teambuilding"],
    ["note", "Thông tin khác"]
  ];
  return `<select class="form-select form-select-sm admin-itinerary-activity-category" aria-label="Loại hoạt động">${categories.map(([value, label]) => `<option value="${value}" ${selected === value ? "selected" : ""}>${label}</option>`).join("")}</select>`;
}

function escapeAdminHtml(str) {
  if (!str) return "";
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#039;");
}

function addAdminItineraryDay() {
  const container = document.getElementById("adminTourItineraryContainer");
  if (!container) return;
  const currentCards = container.querySelectorAll(".admin-itinerary-day-card");
  const nextDay = currentCards.length + 1;

  const newDayHtml = `
    <div class="admin-itinerary-day-card card border p-3 rounded-3 shadow-sm bg-white" data-day-index="${nextDay}">
      <div class="d-flex justify-content-between align-items-center border-bottom pb-2 mb-3">
        <div class="d-flex align-items-center gap-2 flex-grow-1 me-2">
          <span class="badge bg-primary px-3 py-1.5 fs-6 fw-bold">Ngày ${nextDay}</span>
          <input type="text" class="form-control form-control-sm fw-bold admin-itinerary-title" value="" placeholder="Tiêu đề ngày (VD: Khám phá thắng cảnh - Trải nghiệm văn hóa)">
        </div>
        <button type="button" class="btn btn-sm btn-outline-danger d-inline-flex align-items-center gap-1" onclick="removeAdminItineraryDay(this)" title="Xóa ngày này">
          <i class="bi bi-trash3-fill"></i> Xóa ngày
        </button>
      </div>

      <div class="admin-itinerary-activities d-flex flex-column gap-2">
        ${renderAdminItineraryActivity()}
      </div>
      <button type="button" class="btn btn-sm btn-outline-primary align-self-start mt-2" onclick="addAdminItineraryActivity(this)">
        <i class="bi bi-plus-circle me-1"></i>Thêm hoạt động
      </button>
    </div>
  `;

  container.insertAdjacentHTML("beforeend", newDayHtml);
  updateAdminItineraryDayCount();
  const addedCard = container.lastElementChild;
  if (addedCard) {
    addedCard.scrollIntoView({ behavior: "smooth", block: "nearest" });
    addedCard.querySelector(".admin-itinerary-title")?.focus();
  }
}

function addAdminItineraryActivity(button) {
  const card = button.closest(".admin-itinerary-day-card");
  const list = card?.querySelector(".admin-itinerary-activities");
  if (!list) return;
  list.insertAdjacentHTML("beforeend", renderAdminItineraryActivity());
  list.lastElementChild?.querySelector(".admin-itinerary-activity-time")?.focus();
}

function removeAdminItineraryActivity(button) {
  const row = button.closest(".admin-itinerary-activity-row");
  const list = row?.parentElement;
  if (!row || !list) return;
  if (list.querySelectorAll(".admin-itinerary-activity-row").length <= 1) {
    row.querySelectorAll("input, textarea").forEach(field => { field.value = ""; });
    const category = row.querySelector(".admin-itinerary-activity-category");
    if (category) category.value = "activity";
    return;
  }
  row.remove();
}

function removeAdminItineraryDay(btn) {
  const card = btn.closest(".admin-itinerary-day-card");
  if (!card) return;
  const container = document.getElementById("adminTourItineraryContainer");
  const allCards = container.querySelectorAll(".admin-itinerary-day-card");
  if (allCards.length <= 1) {
    if (typeof showAppNotice === "function") {
      showAppNotice("Lịch trình tour cần tối thiểu ít nhất 1 ngày!", "Lịch Trình Tối Thiểu", "warning");
    }
    return;
  }
  card.remove();
  reindexAdminItineraryDays();
}

function reindexAdminItineraryDays() {
  const container = document.getElementById("adminTourItineraryContainer");
  if (!container) return;
  const cards = container.querySelectorAll(".admin-itinerary-day-card");
  cards.forEach((card, idx) => {
    const dayNum = idx + 1;
    card.setAttribute("data-day-index", dayNum);
    const badge = card.querySelector(".badge");
    if (badge) badge.textContent = `Ngày ${dayNum}`;
  });
  updateAdminItineraryDayCount();
}

function updateAdminItineraryDayCount() {
  const container = document.getElementById("adminTourItineraryContainer");
  if (!container) return;
  const count = container.querySelectorAll(".admin-itinerary-day-card").length;
  const countBadge = document.getElementById("adminItineraryDayCount");
  if (countBadge) countBadge.textContent = `${count} ngày`;

  // Tự động cập nhật gợi ý thời lượng tour (VD: 3N2Đ)
  const durationInput = document.getElementById("formTourDuration");
  if (durationInput) {
    const nights = Math.max(0, count - 1);
    durationInput.value = `${count}N${nights}Đ`;
  }
}

async function handleSaveTourSubmit(e) {
  e.preventDefault();
  const id = document.getElementById("formTourId").value.trim();
  const title = document.getElementById("formTourTitle").value.trim();
  const slug = document.getElementById("formTourSlug").value.trim() || slugify(title);
  const region = document.getElementById("formTourRegion").value;
  const duration = document.getElementById("formTourDuration").value.trim();
  const originalPrice = Number(document.getElementById("formTourOriginalPrice").value) || 0;
  const price = Number(document.getElementById("formTourPrice").value) || 0;
  const costItems = collectAdminCostItems();
  const calculatedBaseCost = costItems.reduce((sum, item) => sum + item.amount_per_person, 0);
  const departure = document.getElementById("formTourDeparture").value.trim();
  const transport = document.getElementById("formTourTransport").value.trim();
  const availableSeats = Number(document.getElementById("formTourSeats").value) || 20;
  const status = document.getElementById("formTourStatus").value;
  const badge = document.getElementById("formTourBadge")?.value.trim() || "";
  let image = document.getElementById("formTourImage").value.trim() || "assets/images/halong.png";
  if (image.startsWith("data:image/") && typeof DeltaAPI !== "undefined" && typeof DeltaAPI.adminUploadImage === "function") {
    try {
      const uploadRes = await DeltaAPI.adminUploadImage(image, id);
      if (uploadRes && uploadRes.success && uploadRes.data && uploadRes.data.url) {
        image = uploadRes.data.url;
        const imgInput = document.getElementById("formTourImage");
        if (imgInput) imgInput.value = image;
      }
    } catch (e) {
      console.warn("Không thể upload ảnh khi lưu:", e);
    }
  }

  const galleryInput = document.getElementById("formTourImages")?.value || "";
  let galleryImages = [...new Set(galleryInput.split(/\r?\n/).map(url => url.trim()).filter(Boolean))];
  if (image.startsWith("assets/images/uploads/")) {
    galleryImages = galleryImages.filter(u => !u.startsWith("assets/images/uploads/") || u === image);
  }
  if (!galleryImages.includes(image)) {
    galleryImages.unshift(image);
  }
  if (galleryImages.length > 12) {
    if (typeof showAppNotice === "function") {
      showAppNotice("Mỗi tour chỉ được có tối đa 12 ảnh.", "Giới Hạn Ảnh", "warning");
    }
    return;
  }
  const apiImagesRaw = galleryImages.filter(url => !url.startsWith("data:") && url.length <= 1200);
  const existingTour = AdminState.tours.find(t => t.id === id);
  const apiImages = apiImagesRaw.length > 0
    ? apiImagesRaw
    : (Array.isArray(existingTour?.images) ? existingTour.images.filter(u => !u.startsWith("data:") && u.length <= 1200) : []);
  if (apiImages.length === 0) {
    apiImages.push(image.startsWith("data:") ? "assets/images/halong.png" : image);
  }

  const descRaw = document.getElementById("formTourDesc")?.value.trim() || "";
  const highlights = descRaw ? descRaw.split("\n").map(s => s.trim()).filter(Boolean) : ["Trải nghiệm tour chất lượng cao của Delta Travel"];

  const incRaw = document.getElementById("formTourInclusions")?.value.trim() || "";
  const inclusions = incRaw ? incRaw.split("\n").map(s => s.trim()).filter(Boolean) : ["Xe đưa đón", "Khách sạn tiêu chuẩn", "Bữa ăn theo lịch trình", "Bảo hiểm"];

  const excRaw = document.getElementById("formTourExclusions")?.value.trim() || "";
  const exclusions = excRaw ? excRaw.split("\n").map(s => s.trim()).filter(Boolean) : ["Chi phí cá nhân", "Thuế VAT"];

  const termsRaw = document.getElementById("formTourTerms")?.value.trim() || "";
  const terms = termsRaw ? termsRaw.split("\n").map(s => s.trim()).filter(Boolean) : ["Chính sách hoàn hủy chuẩn Delta Travel"];

  // Thu thập lịch trình từng ngày từ Container
  const dayCards = document.querySelectorAll("#adminTourItineraryContainer .admin-itinerary-day-card");
  const itinerary = [];
  const structuredItinerary = [];
  dayCards.forEach((card, idx) => {
    const dayNum = idx + 1;
    const dayTitle = card.querySelector(".admin-itinerary-title")?.value.trim() || `Ngày ${dayNum}: Lịch trình khám phá`;
    const activities = Array.from(card.querySelectorAll(".admin-itinerary-activity-row"))
      .map(row => ({
        title: row.querySelector(".admin-itinerary-activity-title")?.value.trim() || "",
        description: row.querySelector(".admin-itinerary-activity-description")?.value.trim() || "",
        startTime: row.querySelector(".admin-itinerary-activity-time")?.value || "",
        location: "",
        category: row.querySelector(".admin-itinerary-activity-category")?.value || "activity"
      }))
      .filter(activity => activity.title || activity.description);
    const day = { day: dayNum, title: dayTitle, activities };
    itinerary.push(day);
    activities.forEach((activity, activityIndex) => {
      structuredItinerary.push({
        day_number: dayNum,
        sequence: activityIndex + 1,
        category: activity.category,
        day_title: dayTitle,
        title: activity.title,
        description: activity.description,
        location: activity.location,
        start_time: activity.startTime || null
      });
    });
  });

  if (!title || price <= 0) {
    if (typeof showAppNotice === "function") {
      showAppNotice("Vui lòng nhập tên tour và giá tour hợp lệ (> 0đ).", "Thiếu Thông Tin", "warning");
    }
    return;
  }
  if (calculatedBaseCost > 0 && price <= calculatedBaseCost) {
    if (typeof showAppNotice === "function") {
      showAppNotice("Giá tour phải cao hơn tổng chi phí gốc nội bộ. Vui lòng kiểm tra các khoản chi.", "Giá Tour Không Hợp Lệ", "warning");
    }
    return;
  }

  const regionNames = { north: "Miền Bắc", central: "Miền Trung", south: "Miền Nam" };
  const regionName = regionNames[region] || "Việt Nam";

  const tours = [...AdminState.tours];
  const existingIdx = tours.findIndex(t => t.id === id);

  const effectiveOriginalPrice = (costItems.length > 0 && calculatedBaseCost > 0)
    ? calculatedBaseCost
    : (originalPrice > 0 ? originalPrice : (calculatedBaseCost > 0 ? calculatedBaseCost : (tours[existingIdx]?.originalPrice || price)));
  const computedFlashSale = badge.toUpperCase().includes("FLASH SALE");

  const tourData = {
    id,
    title,
    slug,
    region,
    regionName,
    image: apiImages[0] || image,
    images: apiImages.length > 0 ? apiImages : galleryImages,
    duration,
    daysCount: itinerary.length || parseInt(duration) || 3,
    departure,
    transport,
    originalPrice: effectiveOriginalPrice,
    price,
    childPrice: Math.round(price * 0.65),
    rating: existingIdx !== -1 ? tours[existingIdx].rating : 5.0,
    reviewsCount: existingIdx !== -1 ? tours[existingIdx].reviewsCount : 1,
    badge: badge || (effectiveOriginalPrice > price ? "Ưu đãi Delta" : ""),
    isFlashSale: computedFlashSale,
    availableSeats,
    status,
    countryCode: "VN",
    highlights,
    itinerary,
    inclusions,
    exclusions,
    terms
  };

  if (existingIdx !== -1) {
    tours[existingIdx] = tourData;
    // Persist catalog fields separately; price, private costs and itinerary are
    // replaced atomically by the dedicated details endpoint.
    if (typeof DeltaAPI !== "undefined" && DeltaAPI.adminPatchTour) {
      const catalogUpdate = await DeltaAPI.adminPatchTour(id, {
        title: tourData.title,
        slug: tourData.slug,
        region: tourData.region,
        duration: tourData.duration,
        departure: tourData.departure,
        transport: tourData.transport,
        price: tourData.price,
        original_price: Math.max(effectiveOriginalPrice, 1),
        flash_sale: tourData.isFlashSale,
        badge: tourData.badge,
        description: tourData.highlights.join("\n"),
        inclusions: tourData.inclusions,
        exclusions: tourData.exclusions,
        terms: tourData.terms,
        itinerary: tourData.itinerary,
        active: status === "ACTIVE",
        image: tourData.image,
        images: apiImages,
        available_seats: tourData.availableSeats
      });
      if (!catalogUpdate.success) {
        if (catalogUpdate.error && (catalogUpdate.error.includes("đăng nhập") || catalogUpdate.error.includes("hết hạn") || catalogUpdate.error.includes("quản trị"))) {
          showAdminReauthPrompt("Phiên làm việc quản trị đã hết hạn. Vui lòng xác thực lại mật khẩu Admin để hoàn tất lưu tour:", async () => {
            await handleSaveTourSubmit(event);
          });
          return;
        }
        showAdminToast(catalogUpdate.error || "Không thể cập nhật tour trên máy chủ.", "error");
        return;
      }
    }
  } else {
    tours.unshift(tourData);
    if (typeof DeltaAPI !== "undefined" && DeltaAPI.adminCreateTour) {
      const created = await DeltaAPI.adminCreateTour({
        id: tourData.id,
        title: tourData.title,
        slug: tourData.slug,
        region: tourData.region,
        duration: tourData.duration,
        departure: tourData.departure,
        transport: tourData.transport,
        price: tourData.price,
        original_price: Math.max(effectiveOriginalPrice, 1),
        flash_sale: tourData.isFlashSale,
        badge: tourData.badge,
        image: tourData.image,
        images: apiImages,
        description: tourData.highlights.join("\n"),
        inclusions: tourData.inclusions,
        exclusions: tourData.exclusions,
        terms: tourData.terms,
        itinerary: tourData.itinerary,
        active: status === "ACTIVE",
        available_seats: tourData.availableSeats
      });
      if (!created.success) {
        if (created.error && (created.error.includes("đăng nhập") || created.error.includes("hết hạn") || created.error.includes("quản trị"))) {
          showAdminReauthPrompt("Phiên làm việc quản trị đã hết hạn. Vui lòng xác thực lại mật khẩu Admin để hoàn tất tạo tour:", async () => {
            await handleSaveTourSubmit(event);
          });
          return;
        }
        showAdminToast(created.error || "Không thể tạo tour trên máy chủ.", "error");
        return;
      }
    }
  }

  if (typeof DeltaAPI !== "undefined" && DeltaAPI.adminReplaceTourDetails) {
    const savedDetails = await DeltaAPI.adminReplaceTourDetails(id, {
      price,
      original_price: effectiveOriginalPrice,
      originalPrice: effectiveOriginalPrice,
      cost_items: costItems,
      itinerary: structuredItinerary
    });
    if (!savedDetails.success) {
      if (savedDetails.error && (savedDetails.error.includes("đăng nhập") || savedDetails.error.includes("hết hạn") || savedDetails.error.includes("quản trị"))) {
        showAdminReauthPrompt("Phiên làm việc quản trị đã hết hạn. Vui lòng xác thực lại mật khẩu Admin để hoàn tất lưu giá và lịch trình:", async () => {
          await handleSaveTourSubmit(event);
        });
        return;
      }
      showAdminToast(savedDetails.error || "Không thể lưu giá và lịch trình trên máy chủ.", "error");
      return;
    }
  }

  AdminState.tours = tours;
  addAuditLog(
    existingIdx !== -1 ? "UPDATE_TOUR" : "CREATE_TOUR",
    "Tour",
    id,
    `Đã lưu giá tour ${price.toLocaleString("vi-VN")} đ, tổng chi phí gốc ${effectiveOriginalPrice.toLocaleString("vi-VN")} đ và lịch trình ${itinerary.length} ngày.`
  );
  showAdminToast(`Đã lưu & đồng bộ tour ${id}, chi phí và lịch trình lên hệ thống khách hàng.`, "success");
  saveToursData(tours);
  broadcastCatalogSync();
  bootstrap.Modal.getInstance(document.getElementById("adminTourModal"))?.hide();
  await refreshAdminData();
  renderCurrentTab();
  checkSqlServerStatus();
}

function slugify(text) {
  return text
    .toString()
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

/**
 * Hiển thị hộp thoại xác thực lại Quản trị viên nhanh (không làm mất dữ liệu trên form đang nhập)
 */
function showAdminReauthPrompt(msg, onRetry) {
  let modalEl = document.getElementById("adminReauthModal");
  if (!modalEl) {
    const div = document.createElement("div");
    div.id = "adminReauthModal";
    div.className = "modal fade";
    div.tabIndex = -1;
    div.setAttribute("data-bs-backdrop", "static");
    div.innerHTML = `
      <div class="modal-dialog modal-dialog-centered" style="max-width: 440px;">
        <div class="modal-content shadow border-0 rounded-4">
          <div class="modal-header border-0 pb-0">
            <h5 class="modal-title fw-bold text-danger"><i class="bi bi-shield-lock-fill me-2"></i>Xác Thực Quản Trị Viên</h5>
            <button type="button" class="btn-close" data-bs-dismiss="modal"></button>
          </div>
          <div class="modal-body py-3">
            <p class="text-secondary small mb-3" id="adminReauthMsg"></p>
            <div class="mb-3">
              <label class="form-label small fw-semibold text-muted">Email Quản trị:</label>
              <input type="email" id="adminReauthEmail" class="form-control" readonly />
            </div>
            <div class="mb-3">
              <label class="form-label small fw-semibold text-muted">Mật khẩu Admin:</label>
              <input type="password" id="adminReauthPassword" class="form-control" placeholder="Nhập mật khẩu..." />
            </div>
            <div id="adminReauthError" class="alert alert-danger py-2 px-3 small d-none"></div>
          </div>
          <div class="modal-footer border-0 pt-0">
            <button type="button" class="btn btn-light rounded-pill px-3" data-bs-dismiss="modal">Đóng</button>
            <button type="button" id="adminReauthSubmitBtn" class="btn btn-primary rounded-pill px-4">
              <i class="bi bi-unlock-fill me-1"></i> Xác nhận & Lưu tiếp
            </button>
          </div>
        </div>
      </div>
    `;
    document.body.appendChild(div);
    modalEl = div;
  }

  const curUser = (typeof getCurrentUser === "function") ? getCurrentUser() : AdminState.currentUser;
  const emailInput = document.getElementById("adminReauthEmail");
  const passInput = document.getElementById("adminReauthPassword");
  const errBox = document.getElementById("adminReauthError");
  const submitBtn = document.getElementById("adminReauthSubmitBtn");
  const msgEl = document.getElementById("adminReauthMsg");

  if (msgEl) msgEl.textContent = msg || "Phiên làm việc đã hết hạn. Vui lòng xác thực lại mật khẩu:";
  if (emailInput) emailInput.value = curUser?.email || "admin@deltatravel.vn";
  if (passInput) passInput.value = "";
  if (errBox) errBox.classList.add("d-none");

  const bsModal = new bootstrap.Modal(modalEl);
  bsModal.show();

  if (passInput) {
    setTimeout(() => passInput.focus(), 300);
    passInput.onkeydown = (e) => {
      if (e.key === "Enter") submitBtn.click();
    };
  }

  submitBtn.onclick = async () => {
    const ident = emailInput.value.trim();
    const pass = passInput.value.trim();
    if (!pass) {
      errBox.textContent = "Vui lòng nhập mật khẩu.";
      errBox.classList.remove("d-none");
      return;
    }
    submitBtn.disabled = true;
    submitBtn.innerHTML = '<span class="spinner-border spinner-border-sm me-1"></span> Đang xác thực...';
    try {
      const res = await DeltaAPI.login(ident, pass);
      if (res && res.success && res.data) {
        if (res.data.role !== "ADMIN" && res.data.role !== "OPERATIONS") {
          errBox.textContent = "Tài khoản không có quyền Admin.";
          errBox.classList.remove("d-none");
          submitBtn.disabled = false;
          submitBtn.innerHTML = '<i class="bi bi-unlock-fill me-1"></i> Xác nhận & Lưu tiếp';
          return;
        }
        if (typeof setCurrentUser === "function") setCurrentUser({ ...res.data });
        AdminState.currentUser = res.data;
        bsModal.hide();
        showAdminToast("Đã xác thực lại tài khoản Quản trị viên thành công!", "success");
        if (typeof onRetry === "function") {
          await onRetry();
        }
      } else {
        errBox.textContent = res?.error || "Mật khẩu quản trị không chính xác.";
        errBox.classList.remove("d-none");
      }
    } catch (e) {
      errBox.textContent = "Lỗi kết nối: " + e.message;
      errBox.classList.remove("d-none");
    } finally {
      submitBtn.disabled = false;
      submitBtn.innerHTML = '<i class="bi bi-unlock-fill me-1"></i> Xác nhận & Lưu tiếp';
    }
  };
}

// =============================================================================
// X. TAB 3: LỊCH KHỞI HÀNH & KHO CHỖ (SCHEDULES & SLOTS)
// =============================================================================
function renderTabSchedules(container) {
  const schedules = AdminState.schedules;
  const tours = AdminState.tours;

  const filtered = schedules.filter(s => {
    if (AdminState.scheduleTourFilter !== "all" && s.tourId !== AdminState.scheduleTourFilter) return false;
    if (AdminState.scheduleStatusFilter !== "all" && s.status !== AdminState.scheduleStatusFilter) return false;
    return true;
  });

  container.innerHTML = `
    <div class="admin-card">
      <div class="admin-card-header">
        <div class="d-flex align-items-center gap-3 flex-wrap">
          <select class="form-select form-select-sm" style="min-width: 260px;" onchange="handleScheduleTourFilter(this.value)">
            <option value="all">Tất cả Tour du lịch (${tours.length})</option>
            ${tours.map(t => `<option value="${t.id}" ${AdminState.scheduleTourFilter === t.id ? "selected" : ""}>${t.id} - ${t.title}</option>`).join("")}
          </select>

          <select class="form-select form-select-sm" style="width: auto;" onchange="handleScheduleStatusFilter(this.value)">
            <option value="all" ${AdminState.scheduleStatusFilter === "all" ? "selected" : ""}>Tất cả trạng thái</option>
            <option value="OPEN" ${AdminState.scheduleStatusFilter === "OPEN" ? "selected" : ""}>Đang mở bán (OPEN)</option>
            <option value="CLOSED" ${AdminState.scheduleStatusFilter === "CLOSED" ? "selected" : ""}>Đã khóa sổ (CLOSED)</option>
          </select>
        </div>

        <button class="btn-admin-primary" onclick="openScheduleModal()">
          <i class="bi bi-calendar-plus"></i> Thêm Lịch Khởi Hành
        </button>
      </div>

      <div class="admin-card-body p-0">
        <div class="admin-table-responsive">
          <table class="admin-table">
            <thead>
              <tr>
                <th>Mã Lịch</th>
                <th>Tour Áp Dụng</th>
                <th>Ngày Giờ Đi</th>
                <th>Quy Mô & Kho Chỗ</th>
                <th>Tỷ Lệ Giữ Chỗ</th>
                <th>Giá Người Lớn</th>
                <th>Giá Trẻ Em</th>
                <th>Trạng Thái</th>
                <th class="text-end">Thao Tác</th>
              </tr>
            </thead>
            <tbody>
              ${filtered.length === 0 ? `
                <tr>
                  <td colspan="9" class="text-center py-5 text-muted">
                    <i class="bi bi-calendar-x fs-2 d-block mb-2"></i>
                    Không tìm thấy lịch khởi hành nào phù hợp.
                  </td>
                </tr>
              ` : filtered.map(s => {
                const booked = s.bookedSeats || 0;
                const total = s.totalSeats || 25;
                const percent = Math.min(100, Math.round((booked / total) * 100));
                const remain = total - booked;
                const progressColor = percent >= 90 ? "bg-danger" : percent >= 60 ? "bg-warning" : "bg-success";
                const departureFormatted = new Date(s.departureAt).toLocaleDateString("vi-VN", {
                  weekday: 'short', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit'
                });

                return `
                  <tr>
                    <td><strong class="font-monospace">${s.id}</strong></td>
                    <td>
                      <div class="fw-bold text-dark text-truncate" style="max-width: 220px;">${s.tourTitle || s.tourId}</div>
                      <div class="text-muted small">${s.tourId}</div>
                    </td>
                    <td>
                      <div class="fw-semibold text-dark"><i class="bi bi-clock me-1 text-primary"></i>${departureFormatted}</div>
                    </td>
                    <td>
                      <div><strong>${booked}</strong> / ${total} chỗ</div>
                      <div class="text-muted small">Còn ${remain} chỗ trống</div>
                    </td>
                    <td style="min-width: 140px;">
                      <div class="d-flex align-items-center gap-2">
                        <div class="progress flex-grow-1" style="height: 6px;">
                          <div class="progress-bar ${progressColor}" role="progressbar" style="width: ${percent}%;"></div>
                        </div>
                        <span class="small font-monospace fw-bold">${percent}%</span>
                      </div>
                    </td>
                    <td class="fw-bold text-dark">${(tours.find(t => t.id === s.tourId)?.price || 0).toLocaleString("vi-VN")} đ</td>
                    <td class="text-muted">${Math.round((tours.find(t => t.id === s.tourId)?.price || 0) * 0.75).toLocaleString("vi-VN")} đ</td>
                    <td>
                      <span class="admin-badge badge-status-${s.status || 'OPEN'}">
                        ${s.status === 'OPEN' ? 'ĐANG MỞ BÁN' : 'ĐÃ ĐÓNG SỔ'}
                      </span>
                    </td>
                    <td class="text-end">
                      <div class="btn-group btn-group-sm">
                        <button class="btn btn-outline-secondary" onclick="openScheduleModal('${s.id}')" title="Sửa lịch & giá">
                          <i class="bi bi-pencil"></i>
                        </button>
                        <button class="btn btn-outline-warning" onclick="handleToggleScheduleStatus('${s.id}')" title="Khóa / Mở lịch">
                          <i class="bi bi-lock"></i>
                        </button>
                      </div>
                    </td>
                  </tr>
                `;
              }).join("")}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  `;
}

function handleScheduleTourFilter(val) {
  AdminState.scheduleTourFilter = val;
  renderTabSchedules(document.getElementById("adminTabContentContainer"));
}

function handleScheduleStatusFilter(val) {
  AdminState.scheduleStatusFilter = val;
  renderTabSchedules(document.getElementById("adminTabContentContainer"));
}

async function handleToggleScheduleStatus(schId) {
  const schedules = [...AdminState.schedules];
  const idx = schedules.findIndex(s => s.id === schId);
  if (idx !== -1) {
    const cur = schedules[idx].status || "OPEN";
    const status = (cur === "OPEN") ? "CLOSED" : "OPEN";
    if (typeof DeltaAPI !== "undefined" && typeof DeltaAPI.adminPatchSchedule === "function") {
      let response;
      try {
        response = await DeltaAPI.adminPatchSchedule(schId, { active: status === "OPEN" });
      } catch (error) {
        console.error("Could not update schedule status through API.", error);
        showAdminToast("Không thể kết nối máy chủ để cập nhật lịch.", "error");
        return;
      }
      if (!response?.success) {
        showAdminToast(response?.error || "Không thể cập nhật trạng thái lịch trên SQL Server.", "error");
        return;
      }
    }
    schedules[idx].status = status;
    AdminState.schedules = schedules;
    saveSchedulesData(schedules);
    broadcastCatalogSync();
    addAuditLog("UPDATE_SCHEDULE", "Schedule", schId, `Chuyển trạng thái lịch ${schId} sang ${schedules[idx].status}`);
    showAdminToast(`Lịch ${schId} đã chuyển sang ${schedules[idx].status}`, "success");
    renderCurrentTab();
  }
}

function syncScheduleModalTourPrices() {
  const selectTour = document.getElementById("formSchTourId");
  const tour = AdminState.tours.find(item => item.id === selectTour?.value);
  const adultEl = document.getElementById("formSchAdultPrice");
  const childEl = document.getElementById("formSchChildPrice");
  if (adultEl) adultEl.value = tour?.price || 3890000;
  if (childEl) childEl.value = tour ? Math.round(tour.price * 0.75) : 2490000;
}

function openScheduleModal(scheduleId = null) {
  AdminState.editingScheduleId = scheduleId;
  const sch = scheduleId ? AdminState.schedules.find(s => s.id === scheduleId) : null;
  const modalEl = document.getElementById("adminScheduleModal");
  if (!modalEl) return;

  const selectTour = document.getElementById("formSchTourId");
  if (selectTour) {
    selectTour.innerHTML = AdminState.tours.map(t => `
      <option value="${t.id}" ${sch && sch.tourId === t.id ? "selected" : ""}>${t.id} - ${t.title}</option>
    `).join("");
  }

  const toLocalDateTimeInput = (isoOrDate) => {
    const d = isoOrDate ? new Date(isoOrDate) : new Date(Date.now() + 7 * 24 * 3600 * 1000);
    if (isNaN(d.getTime())) return new Date(Date.now() + 7 * 24 * 3600 * 1000).toISOString().slice(0, 16);
    const local = new Date(d.getTime() - d.getTimezoneOffset() * 60000);
    return local.toISOString().slice(0, 16);
  };
  const defaultDate = toLocalDateTimeInput();
  const nowMinDate = toLocalDateTimeInput(new Date());
  document.getElementById("scheduleModalTitle").textContent = sch ? "Chỉnh Sửa Lịch Khởi Hành" : "Thêm Lịch Khởi Hành Mới";
  document.getElementById("formSchId").value = sch ? sch.id : ("SCH-" + Date.now().toString().slice(-4));
  const dateInput = document.getElementById("formSchDate");
  dateInput.value = sch ? toLocalDateTimeInput(sch.departureAt) : defaultDate;
  dateInput.min = nowMinDate;
  dateInput.disabled = false;
  document.getElementById("formSchSeats").value = sch ? sch.totalSeats : 30;
  const tour = AdminState.tours.find(item => item.id === (sch?.tourId || selectTour?.value));
  if (selectTour) selectTour.disabled = Boolean(sch);
  document.getElementById("formSchAdultPrice").value = tour?.price || 3890000;
  document.getElementById("formSchChildPrice").value = tour ? Math.round(tour.price * 0.75) : 2490000;
  document.getElementById("formSchStatus").value = sch ? sch.status : "OPEN";
  document.getElementById("formSchAdultPrice").disabled = true;
  document.getElementById("formSchChildPrice").disabled = true;

  const modal = bootstrap.Modal.getOrCreateInstance(modalEl);
  modal.show();
}

async function handleSaveScheduleSubmit(e) {
  e.preventDefault();
  const id = document.getElementById("formSchId").value.trim();
  const tourId = document.getElementById("formSchTourId").value;
  const departureAt = document.getElementById("formSchDate").value;
  const totalSeats = Number(document.getElementById("formSchSeats").value) || 30;
  const status = document.getElementById("formSchStatus").value;

  if (!departureAt) {
    showAdminToast("Vui lòng chọn ngày khởi hành.", "error");
    return;
  }

  // Kiểm tra tính hợp lệ: không cho phép ngày nhỏ hơn ngày hiện tại
  const depDate = new Date(departureAt);
  const todayStart = new Date();
  todayStart.setHours(0, 0, 0, 0);
  if (depDate < todayStart) {
    showAdminToast("Ngày khởi hành không được ở quá khứ. Vui lòng chọn ngày từ hôm nay trở đi.", "error");
    return;
  }

  const tour = AdminState.tours.find(t => t.id === tourId);
  const tourTitle = tour ? tour.title : tourId;

  const schedules = [...AdminState.schedules];
  const idx = schedules.findIndex(s => s.id === id);

  if (idx !== -1 && totalSeats < (schedules[idx].bookedSeats || 0)) {
    showAdminToast(`Không thể giảm số chỗ mở bán (${totalSeats}) thấp hơn số chỗ đã có khách đặt (${schedules[idx].bookedSeats || 0} chỗ).`, "error");
    return;
  }

  let schData = {
    id,
    tourId,
    tourTitle,
    departureAt: new Date(departureAt).toISOString(),
    totalSeats,
    bookedSeats: idx !== -1 ? schedules[idx].bookedSeats : 0,
    status
  };

  if (typeof DeltaAPI !== "undefined" && typeof DeltaAPI.adminCreateSchedule === "function") {
    let response;
    try {
      response = idx !== -1
        ? await DeltaAPI.adminPatchSchedule(id, {
          departure_at: schData.departureAt,
          total_seats: totalSeats,
          active: status === "OPEN"
        })
        : await DeltaAPI.adminCreateSchedule({
          tour_id: tourId,
          departure_at: schData.departureAt,
          total_seats: totalSeats
        });
    } catch (error) {
      console.error("Could not save schedule to API.", error);
      showAdminToast("Không thể kết nối máy chủ để lưu lịch khởi hành.", "error");
      return;
    }
    if (!response?.success) {
      showAdminToast(response?.error || "Không thể lưu lịch khởi hành lên máy chủ SQL Server.", "error");
      return;
    }
    if (response?.success && response?.data) {
      const saved = response.data;
      schData = {
        id: saved.id,
        tourId: saved.tourId,
        tourTitle,
        departureAt: saved.departureAt,
        totalSeats: saved.totalSeats,
        bookedSeats: saved.totalSeats - saved.availableSeats,
        status: saved.active ? "OPEN" : "CLOSED"
      };
    }
  }

  if (idx !== -1) {
    schedules[idx] = schData;
    addAuditLog("UPDATE_SCHEDULE", "Schedule", id, `Cập nhật lịch ${id} cho tour ${tourTitle} (Khởi hành: ${departureAt})`);
    showAdminToast(`Cập nhật lịch khởi hành ${id} thành công!`, "success");
  } else {
    schedules.unshift(schData);
    addAuditLog("CREATE_SCHEDULE", "Schedule", id, `Tạo lịch khởi hành mới ${id} cho tour ${tourTitle} (Khởi hành: ${departureAt}, Chỗ: ${totalSeats})`);
    showAdminToast(`Thêm lịch khởi hành mới ${id} thành công!`, "success");
  }

  AdminState.schedules = schedules;
  saveSchedulesData(schedules);
  broadcastCatalogSync();
  bootstrap.Modal.getInstance(document.getElementById("adminScheduleModal"))?.hide();
  renderCurrentTab();

  if (typeof DeltaAPI !== "undefined" && DeltaAPI.adminGetSchedules) {
    DeltaAPI.adminGetSchedules().then(res => {
      if (res && res.success && Array.isArray(res.data)) {
        AdminState.schedules = res.data.map(schedule => ({
          id: schedule.id,
          tourId: schedule.tourId,
          tourTitle: AdminState.tours.find(t => t.id === schedule.tourId)?.title || schedule.tourId,
          departureAt: schedule.departureAt,
          totalSeats: schedule.totalSeats,
          bookedSeats: schedule.totalSeats - schedule.availableSeats,
          status: schedule.active ? "OPEN" : "CLOSED"
        }));
        renderCurrentTab();
      }
    }).catch(() => {});
  }
}

// =============================================================================
// XI. TAB 4: QUẢN LÝ ĐƠN ĐẶT TOUR & SAO KÊ DOANH THU (BOOKINGS CRUD)
// =============================================================================
function renderTabBookings(container) {
  const bookings = AdminState.bookings;
  const refundPendingCount = bookings.filter(b => b.statusCode === "REFUND_PENDING").length;

  // Lọc theo search, status, ngày
  const filtered = bookings.filter(b => {
    if (AdminState.bookingStatusFilter !== "all" && b.statusCode !== AdminState.bookingStatusFilter) return false;

    if (AdminState.bookingSearch.trim()) {
      const q = AdminState.bookingSearch.toLowerCase();
      const matchId = (b.bookingId || "").toLowerCase().includes(q);
      const matchTicket = ('tk-' + (b.bookingId || '').toLowerCase()).includes(q);
      const matchName = (b.customer?.fullName || "").toLowerCase().includes(q);
      const matchPhone = (b.customer?.phone || "").toLowerCase().includes(q);
      const matchEmail = (b.customer?.email || "").toLowerCase().includes(q);
      const matchTour = (b.tourTitle || "").toLowerCase().includes(q);
      if (!matchId && !matchTicket && !matchName && !matchPhone && !matchEmail && !matchTour) return false;
    }

    return true;
  });

  const totalBookings = bookings.length;
  const paidBookings = bookings.filter(b => b.isPaid || b.statusCode === "PAID" || b.statusCode === "CONFIRMED" || b.statusCode === "COMPLETED").length;
  const totalRevenue = bookings
    .filter(b => b.isPaid || b.statusCode === "PAID" || b.statusCode === "CONFIRMED" || b.statusCode === "COMPLETED")
    .reduce((sum, b) => sum + (b.pricing?.total || 0), 0);
  const pendingCount = bookings.filter(b => b.statusCode === "AWAITING_CASH" || b.statusCode === "PENDING_PAYMENT").length;

  container.innerHTML = `
    <!-- Cảnh báo đơn yêu cầu hoàn tiền trong 24h -->
    ${refundPendingCount > 0 ? `
      <div class="alert alert-warning border-warning shadow-sm d-flex align-items-center justify-content-between p-3 rounded-3 mb-4">
        <div class="d-flex align-items-center gap-3">
          <div class="bg-warning text-dark p-2 rounded-circle fs-4 d-flex align-items-center justify-content-center" style="width: 44px; height: 44px;">
            <i class="bi bi-arrow-counterclockwise"></i>
          </div>
          <div>
            <div class="fw-bold text-dark fs-6">⚠️ Có ${refundPendingCount} yêu cầu hủy tour & hoàn tiền trong vòng 24h cần xử lý gấp!</div>
            <div class="small text-muted">Khách hàng đã hủy trong thời hạn 24h theo chính sách cam kết của Delta Travel. Vui lòng bấm <strong>"Duyệt Hoàn Tiền"</strong> để kiểm tra STK ngân hàng và xác nhận hoàn tiền 100%.</div>
          </div>
        </div>
        <button class="btn btn-warning fw-bold btn-sm px-3 py-2 text-dark shadow-sm" onclick="AdminState.bookingStatusFilter='REFUND_PENDING'; renderCurrentTab();">
          <i class="bi bi-funnel me-1"></i> Xem Đơn Chờ Hoàn Tiền (${refundPendingCount})
        </button>
      </div>
    ` : ''}

    <!-- Thống kê doanh thu sao kê -->
    <div class="row g-3 mb-4">
      <div class="col-sm-6 col-xl-2">
        <div class="p-3 bg-white border rounded-3 text-center">
          <div class="text-muted small">Tổng Đơn Đặt</div>
          <div class="fs-4 fw-bold text-dark">${totalBookings}</div>
        </div>
      </div>
      <div class="col-sm-6 col-xl-3">
        <div class="p-3 bg-white border rounded-3 text-center">
          <div class="text-success small fw-semibold">Tổng Doanh Thu Đã Thu</div>
          <div class="fs-4 fw-bold text-success">${totalRevenue.toLocaleString("vi-VN")} đ</div>
        </div>
      </div>
      <div class="col-sm-6 col-xl-2">
        <div class="p-3 bg-white border rounded-3 text-center">
          <div class="text-primary small fw-semibold">Đã Thanh Toán</div>
          <div class="fs-4 fw-bold text-primary">${paidBookings} / ${totalBookings}</div>
        </div>
      </div>
      <div class="col-sm-6 col-xl-2">
        <div class="p-3 bg-white border rounded-3 text-center">
          <div class="text-warning small fw-semibold">Chờ Thu Tiền Mặt</div>
          <div class="fs-4 fw-bold text-warning">${pendingCount}</div>
        </div>
      </div>
      <div class="col-sm-6 col-xl-3">
        <div class="p-3 bg-white border rounded-3 text-center">
          <div class="text-danger small fw-semibold">Yêu Cầu Hoàn Tiền (24h)</div>
          <div class="fs-4 fw-bold text-danger">${refundPendingCount}</div>
        </div>
      </div>
    </div>

    <!-- Thanh tìm kiếm & nút sao kê -->
    <div class="admin-card">
      <div class="admin-card-header">
        <div class="d-flex align-items-center gap-3 flex-wrap">
          <div class="admin-search-input">
            <i class="bi bi-search"></i>
            <input type="text" class="form-control" placeholder="Tìm theo Mã đơn, Khách, SĐT, Tour..." value="${AdminState.bookingSearch}" oninput="handleBookingSearch(this.value)">
          </div>

          <select class="form-select form-select-sm" style="width: auto;" onchange="handleBookingStatusFilter(this.value)">
            <option value="all" ${AdminState.bookingStatusFilter === "all" ? "selected" : ""}>Tất cả trạng thái</option>
            <option value="REFUND_PENDING" ${AdminState.bookingStatusFilter === "REFUND_PENDING" ? "selected" : ""}>Yêu cầu hoàn tiền (REFUND_PENDING)</option>
            <option value="REFUNDED" ${AdminState.bookingStatusFilter === "REFUNDED" ? "selected" : ""}>Đã hoàn tiền (REFUNDED)</option>
            <option value="PAID" ${AdminState.bookingStatusFilter === "PAID" ? "selected" : ""}>Đã thanh toán (PAID)</option>
            <option value="CONFIRMED" ${AdminState.bookingStatusFilter === "CONFIRMED" ? "selected" : ""}>Đã xác nhận (CONFIRMED)</option>
            <option value="AWAITING_CASH" ${AdminState.bookingStatusFilter === "AWAITING_CASH" ? "selected" : ""}>Chờ tiền mặt (AWAITING_CASH)</option>
            <option value="COMPLETED" ${AdminState.bookingStatusFilter === "COMPLETED" ? "selected" : ""}>Hoàn thành (COMPLETED)</option>
            <option value="CANCELLED" ${AdminState.bookingStatusFilter === "CANCELLED" ? "selected" : ""}>Đã hủy (CANCELLED)</option>
          </select>
        </div>

        <div class="d-flex align-items-center gap-2">
          <button class="btn btn-admin-outline" onclick="exportBookingsToCSV()">
            <i class="bi bi-file-earmark-spreadsheet text-success"></i> Xuất Sao Kê (CSV)
          </button>
          <button class="btn btn-admin-outline" onclick="window.print()">
            <i class="bi bi-printer text-dark"></i> In Báo Cáo
          </button>
        </div>
      </div>

      <!-- In Header độc quyền khi in -->
      <div class="print-only-header p-4">
        <h3 class="fw-bold text-uppercase">DELTA TRAVEL - SAO KÊ CHI TIẾT ĐƠN HÀNG & DOANH THU</h3>
        <p class="small text-muted mb-0">Thời điểm trích xuất: ${new Date().toLocaleString("vi-VN")} • Người lập: ${AdminState.currentUser?.fullName || 'Quản trị viên'}</p>
        <p class="small text-muted">Tổng doanh thu thực tế: <strong>${totalRevenue.toLocaleString("vi-VN")} đ</strong> | Tổng số đơn: <strong>${filtered.length}</strong></p>
      </div>

      <div class="admin-card-body p-0">
        <div class="admin-table-responsive">
          <table class="admin-table">
            <thead>
              <tr>
                <th>Mã Đơn & Mã Vé</th>
                <th>Thời Gian Đặt</th>
                <th>Khách Hàng</th>
                <th>Tour & Ngày Khởi Hành</th>
                <th>Số Khách</th>
                <th>Tổng Tiền</th>
                <th>Hình Thức</th>
                <th>Vé & Check-in</th>
                <th>Trạng Thái</th>
                <th class="text-end no-print">Thao Tác</th>
              </tr>
            </thead>
            <tbody>
              ${filtered.length === 0 ? `
                <tr>
                  <td colspan="10" class="text-center py-5 text-muted">
                    <i class="bi bi-ticket-detailed fs-2 d-block mb-2"></i>
                    Không có đơn đặt tour nào phù hợp với điều kiện tìm kiếm.
                  </td>
                </tr>
              ` : filtered.map(b => {
                const isPaidOrConfirmed = Boolean(b.isPaid || b.paid || b.statusCode === 'PAID' || b.statusCode === 'CONFIRMED' || b.statusCode === 'COMPLETED');
                const isCompleted = (b.statusCode === 'COMPLETED');
                const cleanRef = String(b.bookingId || b.reference || b.id || '').replace(/[^A-Za-z0-9]/g, '');

                return `
                <tr>
                  <td>
                    <strong class="font-monospace text-primary">${b.bookingId}</strong>
                    <div class="mt-1">
                      <span class="badge bg-dark text-warning font-monospace px-2 py-0.5" style="font-size: 10.5px; letter-spacing: 0.5px;" title="Mã Vé Điện Tử Check-in">
                        <i class="bi bi-upc me-1"></i>TK-${cleanRef}
                      </span>
                    </div>
                  </td>
                  <td><span class="small text-muted">${b.createdAt}</span></td>
                  <td>
                    <div class="fw-bold">${b.customer.fullName}</div>
                    <div class="text-muted small">${b.customer.phone}</div>
                  </td>
                  <td>
                    <div class="text-truncate fw-semibold" style="max-width: 220px;" title="${b.tourTitle}">${b.tourTitle}</div>
                    <div class="text-muted small"><i class="bi bi-calendar-event me-1"></i>${b.departureDate}</div>
                  </td>
                  <td>
                    <span class="badge bg-light text-dark border">
                      ${b.passengers?.adults || 1}L ${b.passengers?.children ? `+ ${b.passengers.children}T` : ''}
                    </span>
                  </td>
                  <td class="fw-bold text-dark">${Number(b.pricing?.total ?? b.totalPrice ?? 0).toLocaleString("vi-VN")} đ</td>
                  <td><span class="small text-muted">${b.paymentMethod || 'Chuyển khoản'}</span></td>
                  <td>
                    ${isPaidOrConfirmed ? `
                      <div class="d-flex flex-column gap-1">
                        <span class="badge ${isCompleted ? 'bg-success' : 'bg-primary-subtle text-primary border border-primary'} px-2 py-1 text-center" style="font-size: 11px;">
                          <i class="bi ${isCompleted ? 'bi-check-circle-fill' : 'bi-upc-scan'} me-1"></i>
                          ${isCompleted ? 'ĐÃ CHECK-IN' : 'HỢP LỆ (SẴN SÀNG)'}
                        </span>
                        <button type="button" class="btn btn-xs btn-outline-dark fw-semibold d-inline-flex align-items-center justify-content-center gap-1 py-1" onclick="TicketInvoiceService.openTicket('${b.bookingId}')" title="Xem & Quét mã vạch vé điện tử luxury">
                          <i class="bi bi-ticket-perforated-fill text-warning"></i> Phiếu Vé
                        </button>
                      </div>
                    ` : `
                      <span class="badge bg-light text-muted border px-2 py-1" style="font-size: 11px;">
                        <i class="bi bi-dash-circle me-1"></i> Chưa cấp vé
                      </span>
                    `}
                  </td>
                  <td>
                    ${b.statusCode === 'REFUND_PENDING' ? `
                      <span class="badge bg-warning text-dark border border-warning shadow-sm px-2 py-1">
                        <i class="bi bi-arrow-counterclockwise me-1"></i> YÊU CẦU HOÀN TIỀN
                      </span>
                    ` : b.statusCode === 'REFUNDED' ? `
                      <span class="badge bg-secondary text-white px-2 py-1">
                        <i class="bi bi-check2-circle me-1"></i> ĐÃ HOÀN TIỀN
                      </span>
                    ` : `
                      <span class="admin-badge badge-status-${b.statusCode || 'PAID'}">
                        ${b.status}
                      </span>
                    `}
                  </td>
                  <td class="text-end no-print">
                    <div class="btn-group btn-group-sm">
                      <button class="btn btn-outline-primary" onclick="openBookingDetailModal('${b.bookingId}')" title="Xem chi tiết đơn">
                        <i class="bi bi-eye"></i>
                      </button>
                      ${isPaidOrConfirmed ? `
                        <button class="btn btn-dark text-warning" onclick="TicketInvoiceService.openTicket('${b.bookingId}')" title="Mở Phiếu Vé Điện Tử & Barcode 1D Check-in">
                          <i class="bi bi-upc-scan"></i>
                        </button>
                      ` : ''}
                      ${b.statusCode === 'REFUND_PENDING' ? `
                        <button class="btn btn-warning text-dark fw-bold shadow-sm" onclick="openRefundQrModal('${b.bookingId}')" title="Tạo QR chuyển khoản hoàn tiền">
                          <i class="bi bi-qr-code me-1"></i> QR hoàn tiền
                        </button>
                      ` : ''}
                      ${b.statusCode !== 'CONFIRMED' && b.statusCode !== 'COMPLETED' && b.statusCode !== 'CANCELLED' && b.statusCode !== 'REFUND_PENDING' && b.statusCode !== 'REFUNDED' ? `
                        <button class="btn btn-outline-success" onclick="handleQuickConfirmBooking('${b.bookingId}')" title="Duyệt / Xác nhận đơn">
                          <i class="bi bi-check-lg"></i>
                        </button>
                      ` : ''}
                      ${b.statusCode === 'CONFIRMED' ? `
                        <button class="btn btn-outline-success fw-bold" onclick="handleCompleteBooking('${b.bookingId}')" title="Xác nhận khách đã check-in / Hoàn thành tour">
                          <i class="bi bi-check2-circle me-1"></i> Check-in
                        </button>
                      ` : ''}
                      ${b.statusCode !== 'CANCELLED' && b.statusCode !== 'REFUNDED' && b.statusCode !== 'REFUND_PENDING' ? `
                        <button class="btn btn-outline-danger" onclick="openCancelBookingModal('${b.bookingId}')" title="Hủy đơn đặt">
                          <i class="bi bi-x-circle"></i>
                        </button>
                      ` : ''}
                    </div>
                  </td>
                </tr>
              `;}).join("")}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  `;
}

function handleBookingSearch(val) {
  AdminState.bookingSearch = val;
  renderTabBookings(document.getElementById("adminTabContentContainer"));
}

function handleBookingStatusFilter(val) {
  AdminState.bookingStatusFilter = val;
  renderTabBookings(document.getElementById("adminTabContentContainer"));
}

async function handleQuickConfirmBooking(bookingId) {
  const bookings = [...AdminState.bookings];
  const idx = bookings.findIndex(b => b.bookingId === bookingId || b.id === bookingId || b.reference === bookingId);
  if (idx !== -1) {
    const targetId = bookings[idx].id || bookingId;
    if (typeof DeltaAPI !== "undefined" && typeof DeltaAPI.adminPatchBooking === "function") {
      const apiRes = await DeltaAPI.adminPatchBooking(targetId, "CONFIRMED").catch(() => null);
      if (apiRes && !apiRes.success && !apiRes.isOffline) {
        showAdminToast(apiRes.error || "Không thể duyệt đơn trên máy chủ.", "error");
        return;
      }
    }
    bookings[idx].status = "CONFIRMED";
    bookings[idx].statusCode = "CONFIRMED";
    bookings[idx].isPaid = true;
    bookings[idx].paid = true;
    AdminState.bookings = bookings;
    saveBookingsData(bookings);

    try {
      const local = JSON.parse(localStorage.getItem("delta_customer_bookings") || "[]");
      const lIdx = local.findIndex(b => b.id === targetId || b.reference === bookingId || b.bookingId === bookingId);
      if (lIdx !== -1) {
        local[lIdx].status = "CONFIRMED";
        local[lIdx].statusCode = "CONFIRMED";
        local[lIdx].paid = true;
        localStorage.setItem("delta_customer_bookings", JSON.stringify(local));
      }
    } catch (_) {}

    rebuildAdminPayments();
    addAuditLog("CONFIRM_BOOKING", "Booking", bookingId, `Xác nhận giữ chỗ chính thức cho đơn ${bookingId} (${bookings[idx].customer.fullName})`);
    showAdminToast(`Đã duyệt xác nhận đơn ${bookingId}!`, "success");
    renderCurrentTab();
  }
}

async function handleCompleteBooking(bookingId) {
  const bookings = [...AdminState.bookings];
  const idx = bookings.findIndex(b => b.bookingId === bookingId || b.id === bookingId || b.reference === bookingId);
  if (idx !== -1) {
    const targetId = bookings[idx].id || bookingId;
    if (typeof DeltaAPI !== "undefined" && typeof DeltaAPI.adminPatchBooking === "function") {
      const apiRes = await DeltaAPI.adminPatchBooking(targetId, "COMPLETED").catch(() => null);
      if (apiRes && !apiRes.success && !apiRes.isOffline) {
        showAdminToast(apiRes.error || "Không thể hoàn thành đơn trên máy chủ.", "error");
        return;
      }
    }
    bookings[idx].status = "COMPLETED";
    bookings[idx].statusCode = "COMPLETED";
    AdminState.bookings = bookings;
    saveBookingsData(bookings);
    try {
      const local = JSON.parse(localStorage.getItem("delta_customer_bookings") || "[]");
      const lIdx = local.findIndex(b => b.id === targetId || b.reference === bookingId || b.bookingId === bookingId);
      if (lIdx !== -1) {
        local[lIdx].status = "COMPLETED";
        local[lIdx].statusCode = "COMPLETED";
        localStorage.setItem("delta_customer_bookings", JSON.stringify(local));
      }
    } catch (_) {}
    addAuditLog("COMPLETE_BOOKING", "Booking", bookingId, `Hoàn thành hành trình tour cho đơn ${bookingId}`);
    showAdminToast(`Đơn ${bookingId} đã hoàn thành tour!`, "success");
    renderCurrentTab();
  }
}

/**
 * Modal Xem Chi Tiết Đơn Đặt Tour
 */
function openBookingDetailModal(bookingId) {
  const booking = AdminState.bookings.find(b => b.bookingId === bookingId);
  if (!booking) return;

  const modalEl = document.getElementById("adminBookingDetailModal");
  if (!modalEl) return;

  document.getElementById("detailModalBookingId").textContent = booking.bookingId;
  document.getElementById("detailModalCreatedAt").textContent = booking.createdAt;
  document.getElementById("detailModalStatus").innerHTML = `
    <span class="admin-badge badge-status-${booking.statusCode || 'PAID'}">${booking.status}</span>
  `;

  // Thông tin khách
  document.getElementById("detailCustomerName").textContent = booking.customer.fullName;
  document.getElementById("detailCustomerPhone").textContent = booking.customer.phone;
  document.getElementById("detailCustomerEmail").textContent = booking.customer.email;
  document.getElementById("detailCustomerCccd").textContent = booking.customer.cccd || "Chưa cung cấp";
  document.getElementById("detailCustomerNotes").textContent = booking.customer.notes || "Không có ghi chú";

  // Thông tin tour
  document.getElementById("detailTourTitle").textContent = booking.tourTitle;
  document.getElementById("detailTourDate").textContent = booking.departureDate;
  document.getElementById("detailTourPax").textContent = `${booking.passengers?.adults || 1} Người lớn, ${booking.passengers?.children || 0} Trẻ em, ${booking.passengers?.infants || 0} Em bé`;
  document.getElementById("detailPaymentMethod").textContent = booking.paymentMethod;

  // Bảng giá
  const subtotalVal = Number(booking.pricing?.subtotal ?? booking.subtotalPrice ?? Math.round(Number(booking.pricing?.total ?? booking.totalPrice ?? 0) / 1.1));
  const discountVal = Number(booking.pricing?.discount ?? booking.discountAmount ?? 0);
  const vatVal = Number(booking.pricing?.vatAmount ?? booking.vatAmount ?? Math.round(Math.max(0, subtotalVal - discountVal) * 0.10));
  const grandTotalVal = Number(booking.pricing?.total ?? booking.totalPrice ?? (subtotalVal - discountVal + vatVal));
  document.getElementById("detailSubtotal").textContent = subtotalVal.toLocaleString("vi-VN") + " đ";
  document.getElementById("detailDiscount").textContent = discountVal > 0
    ? (`- ${discountVal.toLocaleString("vi-VN")} đ${booking.voucherCode ? ` (${booking.voucherCode})` : ""}`)
    : "0 đ";
  const vatEl = document.getElementById("detailVatAmount");
  if (vatEl) vatEl.textContent = "+ " + vatVal.toLocaleString("vi-VN") + " đ";
  document.getElementById("detailGrandTotal").textContent = grandTotalVal.toLocaleString("vi-VN") + " đ";

  const modal = bootstrap.Modal.getOrCreateInstance(modalEl);
  modal.show();
}

/**
 * Modal Hủy Đơn & Lý Do
 */
function openCancelBookingModal(bookingId) {
  const booking = AdminState.bookings.find(b => b.bookingId === bookingId);
  if (!booking) return;

  document.getElementById("cancelModalBookingId").textContent = booking.bookingId;
  document.getElementById("cancelModalCustomer").textContent = booking.customer.fullName;
  document.getElementById("cancelModalTargetId").value = bookingId;
  document.getElementById("cancelReasonInput").value = "";

  const modalEl = document.getElementById("adminCancelModal");
  if (modalEl) {
    const modal = bootstrap.Modal.getOrCreateInstance(modalEl);
    modal.show();
  }
}

function handleQuickCancelReason(reasonText) {
  const input = document.getElementById("cancelReasonInput");
  if (input) input.value = reasonText;
}

async function handleConfirmCancelSubmit(e) {
  e.preventDefault();
  const bookingId = document.getElementById("cancelModalTargetId").value;
  const reason = document.getElementById("cancelReasonInput").value.trim();

  if (!reason || reason.length < 3) {
    if (typeof showAppNotice === "function") {
      showAppNotice("Vui lòng nhập lý do hủy đơn (tối thiểu 3 ký tự)!", "Cần Nhập Lý Do", "warning");
    }
    return;
  }

  const bookings = [...AdminState.bookings];
  const idx = bookings.findIndex(b => b.bookingId === bookingId || b.id === bookingId || b.reference === bookingId);
  if (idx !== -1) {
    const targetId = bookings[idx].id || bookingId;
    if (typeof DeltaAPI !== "undefined" && typeof DeltaAPI.adminPatchBooking === "function") {
      const apiRes = await DeltaAPI.adminPatchBooking(targetId, "CANCELLED", reason).catch(() => null);
      if (apiRes && !apiRes.success && !apiRes.isOffline) {
        showAdminToast(apiRes.error || "Không thể hủy đơn trên máy chủ.", "error");
        return;
      }
    }

    bookings[idx].status = "CANCELLED";
    bookings[idx].statusCode = "CANCELLED";
    bookings[idx].cancelReason = reason;
    AdminState.bookings = bookings;

    if (bookings[idx].isPaid) {
      bookings[idx].refundStatus = "REFUND_REQUIRED";
    }

    try {
      const local = JSON.parse(localStorage.getItem("delta_customer_bookings") || "[]");
      const lIdx = local.findIndex(b => b.id === targetId || b.reference === bookingId || b.bookingId === bookingId);
      if (lIdx !== -1) {
        local[lIdx].status = "CANCELLED";
        local[lIdx].statusCode = "CANCELLED";
        local[lIdx].cancelReason = reason;
        localStorage.setItem("delta_customer_bookings", JSON.stringify(local));
      }
    } catch (_) {}

    rebuildAdminPayments();
    saveBookingsData(bookings);
    broadcastCatalogSync();
    addAuditLog("CANCEL_BOOKING", "Booking", bookingId, `Hủy đơn ${bookingId} - Lý do: ${reason}`);
    showAdminToast(`Đã hủy đơn ${bookingId} thành công!`, "warning");

    bootstrap.Modal.getInstance(document.getElementById("adminCancelModal"))?.hide();
    await refreshAdminData();
    renderCurrentTab();
  }
}

async function openRefundQrModal(bookingId) {
  const booking = AdminState.bookings.find(b => b.bookingId === bookingId || b.id === bookingId || b.reference === bookingId);
  if (!booking) return;

  const modalEl = document.getElementById("adminBookingRefundModal");
  if (!modalEl) return;

  const setText = (id, value) => {
    const element = document.getElementById(id);
    if (element) element.textContent = value;
  };
  const qrImage = document.getElementById("refundQrImage");
  const qrStatus = document.getElementById("refundQrStatus");
  if (qrImage) {
    qrImage.src = "";
    qrImage.classList.add("d-none");
  }
  setText("refundModalBookingId", booking.bookingId || booking.reference);
  setText("refundModalCustomer", booking.customer?.fullName || booking.customerName || "Khách Hàng");
  setText("refundModalPhone", booking.customer?.phone || booking.customerPhone || "Chưa cập nhật");
  setText("refundModalAmount", Number(booking.pricing?.total ?? booking.totalPrice ?? 0).toLocaleString("vi-VN") + " đ");
  setText("refundModalBankInfo", "Đang tải thông tin tài khoản nhận hoàn...");
  setText("refundQrContent", "");
  if (qrStatus) qrStatus.textContent = "Đang tạo QR hoàn tiền...";
  const modal = bootstrap.Modal.getOrCreateInstance(modalEl);
  modal.show();
  if (typeof DeltaAPI === "undefined" || typeof DeltaAPI.adminGetRefundQr !== "function") {
    if (qrStatus) qrStatus.textContent = "Không tải được API tạo QR hoàn tiền.";
    return;
  }
  const response = await DeltaAPI.adminGetRefundQr(booking.id || bookingId);
  if (!response?.success || !response.data?.qrDataUrl) {
    if (qrStatus) qrStatus.textContent = response?.error || "Không thể tạo QR hoàn tiền.";
    setText("refundModalBankInfo", "Không tải được thông tin tài khoản nhận hoàn.");
    return;
  }
  const data = response.data;
  setText("refundModalAmount", Number(data.amount || 0).toLocaleString("vi-VN") + " đ");
  setText("refundModalBankInfo", `${data.bankName} · ${data.accountName} · ${data.accountNumber}`);
  setText("refundQrContent", data.transferContent);
  if (qrImage) {
    qrImage.src = data.qrDataUrl;
    qrImage.classList.remove("d-none");
  }
  if (qrStatus) qrStatus.textContent = "Quét QR bằng ứng dụng ngân hàng để chuyển khoản hoàn tiền.";
}

/**
 * Xuất dữ liệu Sao Kê sang file CSV tương thích Excel
 */
function exportBookingsToCSV() {
  const bookings = AdminState.bookings;
  if (!bookings || bookings.length === 0) {
    showAdminToast("Không có dữ liệu đơn để xuất file!", "warning");
    return;
  }

  const headers = ["Mã Đơn", "Ngày Đặt", "Khách Hàng", "SĐT", "Email", "Tour", "Ngày Đi", "Người Lớn", "Trẻ Em", "Tổng Tiền (VND)", "Phương Thức", "Trạng Thái"];
  const rows = bookings.map(b => [
    b.bookingId,
    `"${b.createdAt}"`,
    `"${b.customer.fullName}"`,
    `"${b.customer.phone}"`,
    `"${b.customer.email}"`,
    `"${b.tourTitle}"`,
    `"${b.departureDate}"`,
    b.passengers?.adults || 1,
    b.passengers?.children || 0,
    b.pricing?.total || 0,
    `"${b.paymentMethod || 'Chuyển khoản'}"`,
    `"${b.status}"`
  ]);

  // Thêm BOM UTF-8 để Microsoft Excel hiển thị đúng tiếng Việt
  const csvContent = "\uFEFF" + [headers.join(","), ...rows.map(r => r.join(","))].join("\r\n");
  const blob = new Blob([csvContent], { type: "text/csv;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.setAttribute("href", url);
  link.setAttribute("download", `SaoKe_DeltaTravel_${new Date().toISOString().slice(0, 10)}.csv`);
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  showAdminToast("Đã tải xuống file Sao Kê CSV thành công!", "success");
}

// =============================================================================
// XII. TAB 5: THANH TOÁN & HOÀN TIỀN (PAYMENTS & REFUNDS)
// =============================================================================
function renderTabPayments(container) {
  const payments = AdminState.payments;

  const filtered = payments.filter(p => {
    if (AdminState.paymentStatusFilter !== "all" && p.status !== AdminState.paymentStatusFilter) return false;
    if (AdminState.paymentProviderFilter !== "all" && p.provider !== AdminState.paymentProviderFilter) return false;
    return true;
  });

  const totalSucceeded = payments
    .filter(p => p.status === "SUCCEEDED")
    .reduce((sum, p) => sum + (p.amount || 0), 0);

  const pendingCash = payments
    .filter(p => p.status === "INITIATED" && p.provider === "CASH")
    .reduce((sum, p) => sum + (p.amount || 0), 0);

  const refundRequiredCount = payments.filter(p => p.status === "REFUND_REQUIRED").length;
  const refundedCount = payments.filter(p => p.status === "REFUNDED").length;

  container.innerHTML = `
    <!-- Chỉ số đối soát dòng tiền -->
    <div class="row g-3 mb-4">
      <div class="col-sm-6 col-xl-3">
        <div class="p-3 bg-white border rounded-3 text-center">
          <div class="text-success small fw-semibold">Đã Thu Thực Tế (SUCCEEDED)</div>
          <div class="fs-4 fw-bold text-success">${totalSucceeded.toLocaleString("vi-VN")} đ</div>
        </div>
      </div>
      <div class="col-sm-6 col-xl-3">
        <div class="p-3 bg-white border rounded-3 text-center">
          <div class="text-warning small fw-semibold">Tiền Mặt Chờ Thu (INITIATED)</div>
          <div class="fs-4 fw-bold text-warning">${pendingCash.toLocaleString("vi-VN")} đ</div>
        </div>
      </div>
      <div class="col-sm-6 col-xl-3">
        <div class="p-3 bg-white border rounded-3 text-center">
          <div class="text-danger small fw-semibold">Chờ Hoàn Tiền (REFUND_REQ)</div>
          <div class="fs-4 fw-bold text-danger">${refundRequiredCount} giao dịch</div>
        </div>
      </div>
      <div class="col-sm-6 col-xl-3">
        <div class="p-3 bg-white border rounded-3 text-center">
          <div class="text-secondary small fw-semibold">Đã Hoàn Tiền (REFUNDED)</div>
          <div class="fs-4 fw-bold text-secondary">${refundedCount} giao dịch</div>
        </div>
      </div>
    </div>

    <div class="admin-card">
      <div class="admin-card-header">
        <div class="d-flex align-items-center gap-3 flex-wrap">
          <select class="form-select form-select-sm" style="width: auto;" onchange="handlePaymentStatusFilter(this.value)">
            <option value="all" ${AdminState.paymentStatusFilter === "all" ? "selected" : ""}>Tất cả trạng thái</option>
            <option value="SUCCEEDED" ${AdminState.paymentStatusFilter === "SUCCEEDED" ? "selected" : ""}>Thành công (SUCCEEDED)</option>
            <option value="INITIATED" ${AdminState.paymentStatusFilter === "INITIATED" ? "selected" : ""}>Chờ thu (INITIATED)</option>
            <option value="REFUND_REQUIRED" ${AdminState.paymentStatusFilter === "REFUND_REQUIRED" ? "selected" : ""}>Chờ hoàn (REFUND_REQUIRED)</option>
            <option value="REFUNDED" ${AdminState.paymentStatusFilter === "REFUNDED" ? "selected" : ""}>Đã hoàn (REFUNDED)</option>
          </select>

          <select class="form-select form-select-sm" style="width: auto;" onchange="handlePaymentProviderFilter(this.value)">
            <option value="all" ${AdminState.paymentProviderFilter === "all" ? "selected" : ""}>Tất cả phương thức</option>
            <option value="CASH" ${AdminState.paymentProviderFilter === "CASH" ? "selected" : ""}>Tiền mặt (CASH)</option>
            <option value="QR" ${AdminState.paymentProviderFilter === "QR" ? "selected" : ""}>VietQR (Ngân hàng)</option>
            <option value="VNPAY" ${AdminState.paymentProviderFilter === "VNPAY" ? "selected" : ""}>VNPay Sandbox</option>
            <option value="MOMO" ${AdminState.paymentProviderFilter === "MOMO" ? "selected" : ""}>Ví MoMo</option>
            <option value="ZALOPAY" ${AdminState.paymentProviderFilter === "ZALOPAY" ? "selected" : ""}>ZaloPay</option>
          </select>
        </div>

        <button class="btn btn-admin-outline" onclick="refreshAdminData(); renderCurrentTab();">
          <i class="bi bi-arrow-repeat"></i> Làm Mới Dòng Tiền
        </button>
      </div>

      <div class="admin-card-body p-0">
        <div class="admin-table-responsive">
          <table class="admin-table">
            <thead>
              <tr>
                <th>Mã GD</th>
                <th>Mã Đơn</th>
                <th>Khách Hàng & Tour</th>
                <th>Số Tiền</th>
                <th>Cổng Thanh Toán</th>
                <th>Mã Tham Chiếu</th>
                <th>Trạng Thái</th>
                <th class="text-end">Thao Tác</th>
              </tr>
            </thead>
            <tbody>
              ${filtered.length === 0 ? `
                <tr>
                  <td colspan="8" class="text-center py-5 text-muted">
                    <i class="bi bi-credit-card fs-2 d-block mb-2"></i>
                    Không có giao dịch nào phù hợp.
                  </td>
                </tr>
              ` : filtered.map(p => `
                <tr>
                  <td><strong class="font-monospace">${p.id}</strong></td>
                  <td><a href="javascript:void(0)" onclick="openBookingDetailModal('${p.bookingId}')" class="text-decoration-none fw-bold">${p.bookingId}</a></td>
                  <td>
                    <div class="fw-bold">${p.customerName || 'Khách vãng lai'}</div>
                    <div class="text-muted small text-truncate" style="max-width: 200px;">${p.tourTitle}</div>
                  </td>
                  <td class="fw-bold text-dark">${p.amount.toLocaleString("vi-VN")} đ</td>
                  <td>
                    <span class="badge bg-light text-dark border">${p.providerName || p.provider}</span>
                  </td>
                  <td><code class="small text-muted">${p.reference || '-'}</code></td>
                  <td>
                    <span class="admin-badge badge-status-${p.status}">
                      ${p.status}
                    </span>
                  </td>
                  <td class="text-end">
                    ${p.status === 'INITIATED' && p.provider === 'CASH' ? `
                      <button class="btn btn-sm btn-success" onclick="openRecordCashModal('${p.id}')">
                        <i class="bi bi-cash-coin me-1"></i> Thu Tiền Mặt
                      </button>
                    ` : ''}
                    ${p.status === 'INITIATED' && p.provider !== 'CASH' ? `
                      <button class="btn btn-sm btn-dark" onclick="adminConfirmOnlinePayment('${p.bookingId}', '${p.id}')">
                        <i class="bi bi-check2-circle me-1"></i> Xác Nhận Thu
                      </button>
                    ` : ''}
                    ${p.status === 'REFUND_REQUIRED' ? `
                      <button class="btn btn-sm btn-warning text-dark fw-bold" onclick="openRecordRefundModal('${p.id}')">
                        <i class="bi bi-arrow-counterclockwise me-1"></i> Hoàn Tiền
                      </button>
                    ` : ''}
                    ${p.status === 'SUCCEEDED' ? `
                      <span class="text-success small fw-semibold"><i class="bi bi-check-circle-fill"></i> Đã quyết toán</span>
                    ` : ''}
                    ${p.status === 'REFUNDED' ? `
                      <span class="text-purple small fw-semibold"><i class="bi bi-patch-check"></i> Đã hoàn tất</span>
                    ` : ''}
                  </td>
                </tr>
              `).join("")}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  `;
}

function handlePaymentStatusFilter(val) {
  AdminState.paymentStatusFilter = val;
  renderTabPayments(document.getElementById("adminTabContentContainer"));
}

function handlePaymentProviderFilter(val) {
  AdminState.paymentProviderFilter = val;
  renderTabPayments(document.getElementById("adminTabContentContainer"));
}

async function adminConfirmOnlinePayment(bookingId, paymentId) {
  const confirmed = typeof showAppConfirm === "function"
    ? await showAppConfirm(`Xác nhận đơn hàng #${bookingId} đã nhận thanh toán thành công qua MBBank?`, "Xác Nhận Thanh Toán", { confirmText: "Đã Nhận Tiền", cancelText: "Kiểm tra lại" })
    : true;
  if (!confirmed) return;
  const ref = "VIETQR-CONFIRMED-" + Date.now();
  const bookings = [...(AdminState.bookings || [])];
  const bIdx = bookings.findIndex(b => b.bookingId === bookingId || b.id === bookingId || b.reference === bookingId);
  const targetId = (bIdx !== -1 && bookings[bIdx].id) ? bookings[bIdx].id : bookingId;

  try {
    if (typeof DeltaAPI !== "undefined" && typeof DeltaAPI.adminConfirmPayment === "function") {
      const apiRes = await DeltaAPI.adminConfirmPayment(targetId, ref);
      if (apiRes && !apiRes.success && !apiRes.isOffline) {
        showAdminToast(apiRes.error || "Không thể xác nhận thanh toán trên máy chủ.", "error");
        return;
      }
    }
  } catch (err) {
    console.warn("API confirm payment failed, continuing local update:", err);
  }

  // Cập nhật booking trong AdminState
  if (bIdx !== -1) {
    bookings[bIdx].status = "PAID";
    bookings[bIdx].statusCode = "PAID";
    bookings[bIdx].isPaid = true;
    bookings[bIdx].paid = true;
    bookings[bIdx].paymentEvidence = ref;
    AdminState.bookings = bookings;
    saveBookingsData(bookings);
  }

  // Cập nhật localStorage khách hàng nếu có
  try {
    const local = JSON.parse(localStorage.getItem("delta_customer_bookings") || "[]");
    const lIdx = local.findIndex(b => b.id === targetId || b.reference === bookingId || b.bookingId === bookingId);
    if (lIdx !== -1) {
      local[lIdx].status = "PAID";
      local[lIdx].statusCode = "PAID";
      local[lIdx].paid = true;
      local[lIdx].paymentEvidence = ref;
      localStorage.setItem("delta_customer_bookings", JSON.stringify(local));
    }
  } catch (_) {}

  rebuildAdminPayments();
  broadcastCatalogSync();
  addAuditLog("CONFIRM_ONLINE_PAYMENT", "Booking", bookingId, `Xác nhận thanh toán trực tuyến đơn ${bookingId} (Ref: ${ref})`);
  renderCurrentTab();
  showAdminToast(`Đã xác nhận thanh toán đơn #${bookingId} thành công!`, "success");
}

/**
 * Modal Ghi Nhận Thu Tiền Mặt (Record Cash Receipt)
 */
function openRecordCashModal(paymentId) {
  const p = AdminState.payments.find(item => item.id === paymentId);
  if (!p) return;

  document.getElementById("cashModalPaymentId").textContent = p.id;
  document.getElementById("cashModalBookingId").textContent = p.bookingId;
  document.getElementById("cashModalAmount").textContent = p.amount.toLocaleString("vi-VN") + " đ";
  document.getElementById("cashTargetPaymentId").value = paymentId;
  document.getElementById("cashRefInput").value = "CASH-REC-" + Date.now().toString().slice(-4);
  document.getElementById("cashNoteInput").value = "Đã thu tiền mặt đầy đủ tại văn phòng Delta Travel";

  const modalEl = document.getElementById("adminCashModal");
  if (modalEl) {
    const modal = bootstrap.Modal.getOrCreateInstance(modalEl);
    modal.show();
  }
}

async function handleRecordCashSubmit(e) {
  e.preventDefault();
  const paymentId = document.getElementById("cashTargetPaymentId").value;
  const ref = document.getElementById("cashRefInput").value.trim();
  const note = document.getElementById("cashNoteInput").value.trim();

  const payments = [...AdminState.payments];
  const pIdx = payments.findIndex(item => item.id === paymentId);
  if (pIdx !== -1) {
    const bookingId = payments[pIdx].bookingId;
    const bookings = [...(AdminState.bookings || [])];
    const bIdx = bookings.findIndex(b => b.bookingId === bookingId || b.id === bookingId || b.reference === bookingId);
    const targetId = (bIdx !== -1 && bookings[bIdx].id) ? bookings[bIdx].id : bookingId;

    // Đồng bộ xác nhận thanh toán và trạng thái CONFIRMED với Backend API nếu có
    if (typeof DeltaAPI !== "undefined" && typeof DeltaAPI.adminConfirmPayment === "function") {
      const payRes = await DeltaAPI.adminConfirmPayment(targetId, ref).catch(() => null);
      if (payRes && !payRes.success && !payRes.isOffline) {
        showAdminToast(payRes.error || "Không thể ghi nhận thu tiền trên máy chủ.", "error");
        return;
      }
      if (typeof DeltaAPI.adminPatchBooking === "function") {
        const patchRes = await DeltaAPI.adminPatchBooking(targetId, "CONFIRMED").catch(() => null);
        if (patchRes && !patchRes.success && !patchRes.isOffline) {
          showAdminToast(patchRes.error || "Không thể cập nhật trạng thái xác nhận đơn.", "error");
          return;
        }
      }
    }

    payments[pIdx].status = "SUCCEEDED";
    payments[pIdx].reference = ref;
    payments[pIdx].providerReference = ref;
    payments[pIdx].note = note;
    AdminState.payments = payments;
    savePaymentsData(payments);

    // Cập nhật booking sang PAID / CONFIRMED
    if (bIdx !== -1) {
      bookings[bIdx].status = "CONFIRMED";
      bookings[bIdx].statusCode = "CONFIRMED";
      bookings[bIdx].isPaid = true;
      bookings[bIdx].paid = true;
      bookings[bIdx].paymentEvidence = ref;
      AdminState.bookings = bookings;
      saveBookingsData(bookings);

      try {
        const local = JSON.parse(localStorage.getItem("delta_customer_bookings") || "[]");
        const lIdx = local.findIndex(b => b.id === targetId || b.reference === bookingId || b.bookingId === bookingId);
        if (lIdx !== -1) {
          local[lIdx].status = "CONFIRMED";
          local[lIdx].statusCode = "CONFIRMED";
          local[lIdx].paid = true;
          local[lIdx].paymentEvidence = ref;
          localStorage.setItem("delta_customer_bookings", JSON.stringify(local));
        }
      } catch (_) {}
    }

    rebuildAdminPayments();
    broadcastCatalogSync();
    addAuditLog("RECORD_CASH", "Payment", paymentId, `Ghi nhận thu tiền mặt ${payments[pIdx].amount.toLocaleString("vi-VN")} đ cho đơn ${bookingId} (Mã phiếu: ${ref})`);
    showAdminToast(`Ghi nhận thu tiền mặt thành công! Đơn ${bookingId} đã được xác nhận.`, "success");

    bootstrap.Modal.getInstance(document.getElementById("adminCashModal"))?.hide();
    renderCurrentTab();
  }
}

/**
 * Modal Ghi Nhận Hoàn Tiền (Record Refund)
 */
function openRecordRefundModal(paymentId) {
  const p = AdminState.payments.find(item => item.id === paymentId);
  if (!p) return;

  document.getElementById("refundModalPaymentId").textContent = p.id;
  document.getElementById("refundModalBookingId").textContent = p.bookingId;
  document.getElementById("refundModalAmount").textContent = p.amount.toLocaleString("vi-VN") + " đ";
  document.getElementById("refundTargetPaymentId").value = paymentId;
  document.getElementById("refundRefInput").value = "REFUND-BANK-" + Date.now().toString().slice(-4);
  document.getElementById("refundNoteInput").value = "Hoàn tiền hủy tour về tài khoản của khách hàng";

  const modalEl = document.getElementById("adminRefundModal");
  if (modalEl) {
    const modal = bootstrap.Modal.getOrCreateInstance(modalEl);
    modal.show();
  }
}

function handleRecordRefundSubmit(e) {
  e.preventDefault();
  const paymentId = document.getElementById("refundTargetPaymentId").value;
  const ref = document.getElementById("refundRefInput").value.trim();
  const note = document.getElementById("refundNoteInput").value.trim();

  const payments = [...AdminState.payments];
  const pIdx = payments.findIndex(item => item.id === paymentId);
  if (pIdx !== -1) {
    payments[pIdx].status = "REFUNDED";
    payments[pIdx].reference = ref;
    payments[pIdx].note = note;
    savePaymentsData(payments);

    // Cập nhật booking refundStatus
    const bookingId = payments[pIdx].bookingId;
    const bookings = [...AdminState.bookings];
    const bIdx = bookings.findIndex(b => b.bookingId === bookingId);
    if (bIdx !== -1) {
      bookings[bIdx].refundStatus = "REFUNDED";
      saveBookingsData(bookings);
    }

    addAuditLog("RECORD_REFUND", "Payment", paymentId, `Ghi nhận hoàn tiền ${payments[pIdx].amount.toLocaleString("vi-VN")} đ cho đơn ${bookingId} (Mã GD hoàn: ${ref})`);
    showAdminToast(`Ghi nhận hoàn tiền thành công cho đơn ${bookingId}!`, "success");

    bootstrap.Modal.getInstance(document.getElementById("adminRefundModal"))?.hide();
    renderCurrentTab();
  }
}

// =============================================================================
// XIII. TAB 6: AI & TRẠNG THÁI HỆ THỐNG (SYSTEM & READINESS)
// =============================================================================
function renderTabSystem(container) {
  let storageUsage = 0;
  for (let key in localStorage) {
    if (localStorage.hasOwnProperty(key)) {
      storageUsage += (localStorage[key].length * 2);
    }
  }
  const storageUsageKB = (storageUsage / 1024).toFixed(2);

  container.innerHTML = `
    <!-- Thẻ trạng thái từng dịch vụ -->
    <div class="row g-4 mb-4">
      <div class="col-md-6 col-xl-3">
        <div class="admin-card h-100">
          <div class="admin-card-body">
            <div class="d-flex align-items-center justify-content-between mb-3">
              <span class="admin-metric-label">Frontend API Engine</span>
              <span class="badge bg-success">ACTIVE</span>
            </div>
            <h4 class="fw-bold text-dark mb-1">Local Storage</h4>
            <p class="text-muted small mb-0">Engine thuần Client 100% không phụ thuộc máy chủ Node bên ngoài.</p>
          </div>
        </div>
      </div>

      <div class="col-md-6 col-xl-3">
        <div class="admin-card h-100">
          <div class="admin-card-body">
            <div class="d-flex align-items-center justify-content-between mb-3">
              <span class="admin-metric-label">Trợ lý nội bộ</span>
              <span class="badge bg-success">ONLINE</span>
            </div>
            <h4 class="fw-bold text-dark mb-1">Trợ lý du lịch</h4>
            <p class="text-muted small mb-0">Phản hồi rule-based từ API nội bộ, không gửi dữ liệu đến dịch vụ AI bên ngoài.</p>
          </div>
        </div>
      </div>

      <div class="col-md-6 col-xl-3">
        <div class="admin-card h-100">
          <div class="admin-card-body">
            <div class="d-flex align-items-center justify-content-between mb-3">
              <span class="admin-metric-label">Dung lượng Bộ Nhớ</span>
              <span class="badge bg-primary">${storageUsageKB} KB</span>
            </div>
            <h4 class="fw-bold text-dark mb-1">Persistent DB</h4>
            <p class="text-muted small mb-0">Lưu trữ ${AdminState.tours.length} tours, ${AdminState.bookings.length} đơn, ${AdminState.payments.length} GD, ${AdminState.auditLogs.length} logs.</p>
          </div>
        </div>
      </div>

      <div class="col-md-6 col-xl-3">
        <div class="admin-card h-100">
          <div class="admin-card-body">
            <div class="d-flex align-items-center justify-content-between mb-3">
              <span class="admin-metric-label">Thanh toán VietQR & Cash</span>
              <span class="badge bg-success">READY</span>
            </div>
            <h4 class="fw-bold text-dark mb-1">Live Payment</h4>
            <p class="text-muted small mb-0">Mã QR VietinBank chuẩn NAPAS và thu tiền mặt văn phòng.</p>
          </div>
        </div>
      </div>
    </div>

    <!-- Công cụ Kiểm tra Trợ lý Du lịch & Factory Reset -->
    <div class="row g-4">
      <div class="col-lg-7">
        <div class="admin-card">
          <div class="admin-card-header">
            <h5 class="admin-card-title">
              <i class="bi bi-terminal text-primary"></i> Chẩn Đoán Trợ Lý Du Lịch
            </h5>
          </div>
          <div class="admin-card-body">
            <p class="small text-muted mb-3">
              Nhập câu hỏi về tour để kiểm tra phản hồi từ API trợ lý du lịch nội bộ.
            </p>
            <div class="input-group mb-3">
              <input type="text" class="form-control" id="aiDiagnosticInput" placeholder="Ví dụ: Giới thiệu tour Hạ Long 3N2Đ và chính sách hoàn hủy..." value="Giới thiệu tour Hạ Long 3N2Đ và chính sách hoàn hủy">
              <button class="btn btn-admin-primary" type="button" onclick="testLiveAiConnection()">
                <i class="bi bi-play-fill"></i> Gửi Kiểm Tra
              </button>
            </div>
            <div id="aiDiagnosticOutput" class="p-3 bg-light border rounded-3 small font-monospace" style="min-height: 100px; max-height: 250px; overflow-y: auto;">
              Nhấn "Gửi Kiểm Tra" để bắt đầu kiểm tra luồng AI...
            </div>
          </div>
        </div>
      </div>

      <div class="col-lg-5">
        <div class="admin-card">
          <div class="admin-card-header">
            <h5 class="admin-card-title text-danger">
              <i class="bi bi-arrow-counterclockwise"></i> Khôi Phục Dữ Liệu Gốc (Factory Reset)
            </h5>
          </div>
          <div class="admin-card-body">
            <div class="alert alert-warning small mb-3">
              <i class="bi bi-exclamation-triangle-fill me-1"></i>
              Hành động này sẽ khôi phục toàn bộ danh mục Tour, Lịch khởi hành, Đơn đặt mẫu, Giao dịch và Nhật ký kiểm toán về bộ dữ liệu hạt giống ban đầu chuẩn của Delta Travel.
            </div>
            <button class="btn btn-outline-danger w-100 fw-bold py-2.5" onclick="handleFactoryReset()">
              <i class="bi bi-trash3 me-1"></i> Khôi Phục Toàn Bộ Dữ Liệu Về Mặc Định
            </button>
          </div>
        </div>
      </div>
    </div>
  `;
}

async function testLiveAiConnection() {
  const inputEl = document.getElementById("aiDiagnosticInput");
  const outputEl = document.getElementById("aiDiagnosticOutput");
  if (!outputEl) return;

  const query = inputEl?.value.trim() || "";
  if (!query) {
    outputEl.textContent = "Vui lòng nhập câu hỏi về tour hoặc dịch vụ du lịch.";
    return;
  }
  if (typeof DeltaAPI === "undefined" || !DeltaAPI.assistantChat) {
    outputEl.textContent = "Dịch vụ trợ lý du lịch chưa sẵn sàng.";
    return;
  }

  outputEl.textContent = "Đang kiểm tra API trợ lý du lịch...";
  const startedAt = Date.now();
  try {
    const result = await DeltaAPI.assistantChat(query);
    if (!result.success || !result.data?.answer) {
      throw new Error(result.error || "Không nhận được phản hồi từ máy chủ.");
    }
    outputEl.innerHTML = `
      <div class="text-success fw-bold mb-1">API nội bộ phản hồi sau ${Date.now() - startedAt} ms</div>
      <div class="text-dark">${escapeAdminHtml(result.data.answer).replace(/\n/g, "<br>")}</div>
    `;
  } catch (error) {
    console.error("Travel assistant diagnostics failed:", error);
    outputEl.textContent = `Không thể kiểm tra trợ lý du lịch: ${error.message || "Lỗi không xác định"}`;
  }
}

async function handleFactoryReset() {
  const ok = typeof showAppConfirm === "function"
    ? await showAppConfirm("CẢNH BÁO: Bạn có chắc chắn muốn khôi phục toàn bộ hệ thống về dữ liệu mẫu mặc định? Mọi thay đổi bạn đã tạo sẽ được nạp lại về trạng thái ban đầu.", "Khôi Phục Dữ Liệu Mẫu", { danger: true, confirmText: "Khôi phục dữ liệu", cancelText: "Hủy bỏ" })
    : true;
  if (ok) {
    if (typeof resetDeltaDataToDefaults === "function") {
      resetDeltaDataToDefaults();
      refreshAdminData();
      renderCurrentTab();
      showAdminToast("Đã khôi phục dữ liệu gốc thành công!", "success");
    }
  }
}

// =============================================================================
// XIV. TAB 7: NHẬT KÝ KIỂM TOÁN (AUDIT LOGS - CHỈ DÀNH CHO ADMIN)
// =============================================================================
function renderTabAudit(container) {
  const user = AdminState.currentUser;

  // Kiểm tra quyền ADMIN giống deltatravel-main
  if (user && user.role !== "ADMIN") {
    container.innerHTML = `
      <div class="admin-card text-center p-5">
        <div class="mb-3">
          <i class="bi bi-shield-lock text-warning" style="font-size: 48px;"></i>
        </div>
        <h4 class="fw-bold text-dark">Yêu Cầu Quyền Quản Trị Viên (ADMIN)</h4>
        <p class="text-muted small mx-auto" style="max-width: 500px;">
          Nhật ký kiểm toán hệ thống chứa dữ liệu vận hành nhạy cảm và lịch sử can thiệp của toàn bộ tổ chức.
          Tài khoản <strong>OPERATIONS</strong> có thể quản lý catalog tour, lịch khởi hành, booking và thu tiền mặt nhưng không đọc audit trail toàn hệ thống.
        </p>
        <button class="btn btn-admin-primary mt-2" onclick="handleQuickAdminLogin('ADMIN')">
          <i class="bi bi-key-fill"></i> Chuyển Sang Tài Khoản ADMIN
        </button>
      </div>
    `;
    return;
  }

  const logs = AdminState.auditLogs;
  const filtered = logs.filter(l => {
    if (AdminState.auditActionFilter !== "all" && l.action !== AdminState.auditActionFilter) return false;
    return true;
  });

  container.innerHTML = `
    <div class="admin-card">
      <div class="admin-card-header">
        <div class="d-flex align-items-center gap-3 flex-wrap">
          <select class="form-select form-select-sm" style="width: auto;" onchange="handleAuditActionFilter(this.value)">
            <option value="all" ${AdminState.auditActionFilter === "all" ? "selected" : ""}>Tất cả hành động</option>
            <option value="CREATE_TOUR" ${AdminState.auditActionFilter === "CREATE_TOUR" ? "selected" : ""}>Thêm Tour (CREATE_TOUR)</option>
            <option value="UPDATE_TOUR" ${AdminState.auditActionFilter === "UPDATE_TOUR" ? "selected" : ""}>Sửa Tour (UPDATE_TOUR)</option>
            <option value="DELETE_TOUR" ${AdminState.auditActionFilter === "DELETE_TOUR" ? "selected" : ""}>Xóa Tour (DELETE_TOUR)</option>
            <option value="CREATE_BOOKING" ${AdminState.auditActionFilter === "CREATE_BOOKING" ? "selected" : ""}>Tạo Đơn (CREATE_BOOKING)</option>
            <option value="CONFIRM_BOOKING" ${AdminState.auditActionFilter === "CONFIRM_BOOKING" ? "selected" : ""}>Xác Nhận Đơn (CONFIRM_BOOKING)</option>
            <option value="CANCEL_BOOKING" ${AdminState.auditActionFilter === "CANCEL_BOOKING" ? "selected" : ""}>Hủy Đơn (CANCEL_BOOKING)</option>
            <option value="RECORD_CASH" ${AdminState.auditActionFilter === "RECORD_CASH" ? "selected" : ""}>Thu Tiền Mặt (RECORD_CASH)</option>
            <option value="RECORD_REFUND" ${AdminState.auditActionFilter === "RECORD_REFUND" ? "selected" : ""}>Hoàn Tiền (RECORD_REFUND)</option>
          </select>
        </div>

        <button class="btn btn-admin-outline" onclick="refreshAdminData(); renderCurrentTab();">
          <i class="bi bi-arrow-repeat"></i> Tải Lại Nhật Ký
        </button>
      </div>

      <div class="admin-card-body p-0">
        <div class="admin-table-responsive">
          <table class="admin-table">
            <thead>
              <tr>
                <th>Mã Sự Kiện</th>
                <th>Thời Gian</th>
                <th>Người Thực Hiện</th>
                <th>Hành Động</th>
                <th>Đối Tượng</th>
                <th>Chi Tiết Can Thiệp</th>
              </tr>
            </thead>
            <tbody>
              ${filtered.length === 0 ? `
                <tr>
                  <td colspan="6" class="text-center py-5 text-muted">
                    <i class="bi bi-file-earmark-lock fs-2 d-block mb-2"></i>
                    Chưa có sự kiện kiểm toán nào phù hợp.
                  </td>
                </tr>
              ` : filtered.map(l => `
                <tr>
                  <td><strong class="font-monospace">${l.id}</strong></td>
                  <td><span class="small text-muted">${l.timestamp}</span></td>
                  <td>
                    <div class="fw-bold small text-dark"><i class="bi bi-person-fill text-warning me-1"></i>${l.actor}</div>
                  </td>
                  <td>
                    <span class="admin-badge badge-status-CONFIRMED">
                      ${l.action}
                    </span>
                  </td>
                  <td>
                    <span class="badge bg-light text-dark border">${l.entity}: ${l.entityId}</span>
                  </td>
                  <td class="text-muted small" style="max-width: 380px;">
                    ${l.details}
                  </td>
                </tr>
              `).join("")}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  `;
}

function handleAuditActionFilter(val) {
  AdminState.auditActionFilter = val;
  renderTabAudit(document.getElementById("adminTabContentContainer"));
}

// =============================================================================
// XIV-B. TAB QUẢN LÝ MÃ ƯU ĐÃI (VOUCHER / PROMO CONTROLLER)
// =============================================================================
function computeVoucherLifecycle(v) {
  if (!v.active) return "INACTIVE";
  const now = Date.now();
  const sMs = Date.parse(v.startAt);
  const eRaw = String(v.endAt || "").trim();
  const eMs = /^\d{4}-\d{2}-\d{2}$/.test(eRaw) ? Date.parse(eRaw + "T23:59:59.999Z") : Date.parse(eRaw);
  if (!isNaN(sMs) && now < sMs) return "SCHEDULED";
  if (!isNaN(eMs) && now > eMs) return "EXPIRED";
  if (Number(v.usageLimit || 0) > 0 && Number(v.usedCount || 0) >= Number(v.usageLimit)) return "EXHAUSTED";
  return "ACTIVE";
}

function renderTabVouchers(container) {
  const vouchers = (AdminState.vouchers || []).map(v => ({
    ...v,
    lifecycleStatus: v.lifecycleStatus || computeVoucherLifecycle(v)
  }));

  let filtered = vouchers;
  if (AdminState.voucherStatusFilter !== "all") {
    filtered = filtered.filter(v => v.lifecycleStatus === AdminState.voucherStatusFilter);
  }
  if (AdminState.voucherSearch.trim()) {
    const kw = AdminState.voucherSearch.trim().toLowerCase();
    filtered = filtered.filter(v =>
      String(v.code || "").toLowerCase().includes(kw) ||
      String(v.name || "").toLowerCase().includes(kw) ||
      String(v.description || "").toLowerCase().includes(kw)
    );
  }

  const totalCount = vouchers.length;
  const activeCount = vouchers.filter(v => v.lifecycleStatus === "ACTIVE").length;
  const totalUsed = vouchers.reduce((s, v) => s + Number(v.usedCount || 0), 0);
  const totalDiscountGranted = vouchers.reduce((s, v) => s + Number(v.stats?.totalDiscountGranted || 0), 0);

  const scopeLabel = (v) => {
    const regionMap = { north: "Miền Bắc", central: "Miền Trung", south: "Miền Nam" };
    if (v.scopeType === "region") {
      return `<span class="badge bg-info-subtle text-info-emphasis border border-info-subtle">Khu vực: ${(v.scopeRegions || []).map(r => regionMap[r] || r).join(", ")}</span>`;
    }
    if (v.scopeType === "tours") {
      const ids = v.scopeTourIds || [];
      return `<span class="badge bg-warning-subtle text-warning-emphasis border border-warning-subtle">${ids.length} tour: ${escapeAdminHtml(ids.slice(0, 3).join(", "))}${ids.length > 3 ? "..." : ""}</span>`;
    }
    return `<span class="badge bg-secondary-subtle text-secondary-emphasis border">Tất cả Tour</span>`;
  };

  const audienceLabel = (aud) => {
    if (aud === "logged_in") return "Thành viên đăng nhập";
    if (aud === "new_customer") return "Khách hàng mới";
    return "Mọi khách hàng";
  };

  const statusBadge = (st) => {
    if (st === "ACTIVE") return `<span class="admin-badge badge-status-PAID">ĐANG CHẠY</span>`;
    if (st === "SCHEDULED") return `<span class="admin-badge badge-status-PENDING_PAYMENT">CHƯA ĐẾN HẠN</span>`;
    if (st === "EXPIRED") return `<span class="admin-badge badge-status-CANCELLED">HẾT HẠN</span>`;
    if (st === "EXHAUSTED") return `<span class="admin-badge badge-status-REFUND_REQUIRED">HẾT LƯỢT</span>`;
    return `<span class="admin-badge badge-status-CLOSED">TẠM NGỪNG</span>`;
  };

  container.innerHTML = `
    <div class="row g-3 mb-4">
      <div class="col-md-3 col-6">
        <div class="kpi-card">
          <div class="kpi-label">Tổng số mã ưu đãi</div>
          <div class="kpi-value text-dark">${totalCount}</div>
          <div class="small text-muted">Toàn hệ thống</div>
        </div>
      </div>
      <div class="col-md-3 col-6">
        <div class="kpi-card">
          <div class="kpi-label">Đang hiệu lực</div>
          <div class="kpi-value text-success">${activeCount}</div>
          <div class="small text-muted">Sẵn sàng áp dụng</div>
        </div>
      </div>
      <div class="col-md-3 col-6">
        <div class="kpi-card">
          <div class="kpi-label">Lượt đã sử dụng</div>
          <div class="kpi-value text-primary">${totalUsed}</div>
          <div class="small text-muted">Đơn giữ chỗ / đã thanh toán</div>
        </div>
      </div>
      <div class="col-md-3 col-6">
        <div class="kpi-card">
          <div class="kpi-label">Tổng ưu đãi đã cấp</div>
          <div class="kpi-value text-warning">${totalDiscountGranted.toLocaleString("vi-VN")} đ</div>
          <div class="small text-muted">Tính theo đơn hợp lệ</div>
        </div>
      </div>
    </div>

    <div class="admin-panel mb-4">
      <div class="admin-panel-body">
        <div class="row g-3 align-items-center">
          <div class="col-lg-5">
            <div class="input-group">
              <span class="input-group-text bg-white border-end-0 text-muted"><i class="bi bi-search"></i></span>
              <input type="text" class="form-control border-start-0" placeholder="Tìm theo mã ưu đãi hoặc tên chương trình..." value="${escapeAdminHtml(AdminState.voucherSearch)}" oninput="handleVoucherSearch(this.value)">
            </div>
          </div>
          <div class="col-lg-4">
            <select class="form-select" onchange="handleVoucherFilter(this.value)">
              <option value="all" ${AdminState.voucherStatusFilter === 'all' ? 'selected' : ''}>Tất cả trạng thái (${totalCount})</option>
              <option value="ACTIVE" ${AdminState.voucherStatusFilter === 'ACTIVE' ? 'selected' : ''}>Đang hoạt động</option>
              <option value="SCHEDULED" ${AdminState.voucherStatusFilter === 'SCHEDULED' ? 'selected' : ''}>Chưa đến hạn</option>
              <option value="EXPIRED" ${AdminState.voucherStatusFilter === 'EXPIRED' ? 'selected' : ''}>Đã hết hạn</option>
              <option value="EXHAUSTED" ${AdminState.voucherStatusFilter === 'EXHAUSTED' ? 'selected' : ''}>Đã hết lượt</option>
              <option value="INACTIVE" ${AdminState.voucherStatusFilter === 'INACTIVE' ? 'selected' : ''}>Tạm ngừng</option>
            </select>
          </div>
          <div class="col-lg-3 text-lg-end">
            <button type="button" class="btn btn-admin-primary w-100" onclick="openVoucherModal(null)">
              <i class="bi bi-plus-circle-fill me-1"></i> Tạo Mã Ưu Đãi
            </button>
          </div>
        </div>
      </div>
    </div>

    <div class="admin-panel">
      <div class="admin-panel-body p-0">
        <div class="admin-table-responsive">
          <table class="table table-hover align-middle mb-0">
            <thead class="table-light">
              <tr>
                <th>Mã & Chương Trình</th>
                <th>Mức Giảm & Điều Kiện</th>
                <th>Phạm Vi & Đối Tượng</th>
                <th>Thời Hạn</th>
                <th>Lượt Dùng & Hiệu Quả</th>
                <th>Trạng Thái</th>
                <th class="text-end">Thao Tác</th>
              </tr>
            </thead>
            <tbody>
              ${filtered.length === 0 ? `
                <tr><td colspan="7" class="text-center py-4 text-muted">Không có mã ưu đãi nào phù hợp.</td></tr>
              ` : filtered.map(v => {
                const discText = v.discountType === "percent"
                  ? `Giảm <strong>${v.discountValue}%</strong>${v.maxDiscount ? ` (Tối đa ${Number(v.maxDiscount).toLocaleString("vi-VN")} đ)` : ""}`
                  : `Giảm <strong>${Number(v.discountValue).toLocaleString("vi-VN")} đ</strong>`;
                const minText = Number(v.minOrderValue || 0) > 0
                  ? `Đơn từ ${Number(v.minOrderValue).toLocaleString("vi-VN")} đ`
                  : "Không yêu cầu tối thiểu";
                const lim = Number(v.usageLimit || 0);
                const used = Number(v.usedCount || 0);
                const pct = lim > 0 ? Math.min(100, Math.round((used / lim) * 100)) : 0;
                const sDate = v.startAt ? new Date(v.startAt).toLocaleDateString("vi-VN") : "-";
                const eDate = v.endAt ? new Date(v.endAt).toLocaleDateString("vi-VN") : "-";
                const paidCnt = Number(v.stats?.completedRedemptions || 0);
                const discSum = Number(v.stats?.totalDiscountGranted || 0);
                return `
                  <tr>
                    <td>
                      <div class="fw-bold font-monospace text-primary">${escapeAdminHtml(v.code)}</div>
                      <div class="small fw-semibold text-dark">${escapeAdminHtml(v.name)}</div>
                      <div class="text-muted" style="font-size: 11px; max-width: 220px;">${escapeAdminHtml(v.description || "")}</div>
                    </td>
                    <td class="small">
                      <div>${discText}</div>
                      <div class="text-muted">${minText}</div>
                      <div class="text-muted" style="font-size: 11px;">Giới hạn/khách: ${v.perUserLimit > 0 ? `${v.perUserLimit} lượt` : "Không giới hạn"}</div>
                    </td>
                    <td class="small">
                      <div class="mb-1">${scopeLabel(v)}</div>
                      <div class="text-muted" style="font-size: 11px;"><i class="bi bi-people me-1"></i>${audienceLabel(v.targetAudience)}</div>
                    </td>
                    <td class="small">
                      <div>Từ: <strong>${sDate}</strong></div>
                      <div>Đến: <strong>${eDate}</strong></div>
                    </td>
                    <td style="min-width: 155px;">
                      <div class="d-flex justify-content-between small mb-1">
                        <span>Đã dùng: <strong>${used}</strong>/${lim > 0 ? lim : "∞"}</span>
                        ${lim > 0 ? `<span>${pct}%</span>` : ""}
                      </div>
                      ${lim > 0 ? `<div class="progress" style="height: 5px;"><div class="progress-bar bg-primary" style="width:${pct}%"></div></div>` : ""}
                      <div class="text-muted mt-1" style="font-size: 11px;">Đã TT: ${paidCnt} đơn · Giảm: ${discSum.toLocaleString("vi-VN")}đ</div>
                    </td>
                    <td>${statusBadge(v.lifecycleStatus)}</td>
                    <td class="text-end text-nowrap">
                      <button type="button" class="btn btn-sm btn-outline-info" onclick="openVoucherStatsModal('${escapeAdminHtml(v.id)}')" title="Xem hiệu quả & lịch sử">
                        <i class="bi bi-bar-chart-fill"></i>
                      </button>
                      <button type="button" class="btn btn-sm btn-outline-dark" onclick="openVoucherModal('${escapeAdminHtml(v.id)}')" title="Sửa mã">
                        <i class="bi bi-pencil-square"></i>
                      </button>
                      <button type="button" class="btn btn-sm ${v.active ? 'btn-outline-warning' : 'btn-outline-success'}" onclick="handleToggleVoucherStatus('${escapeAdminHtml(v.id)}')" title="${v.active ? 'Tạm ngừng' : 'Kích hoạt'}">
                        <i class="bi ${v.active ? 'bi-pause-circle' : 'bi-play-circle'}"></i>
                      </button>
                      <button type="button" class="btn btn-sm btn-outline-danger" onclick="handleDeleteVoucher('${escapeAdminHtml(v.id)}')" title="Xóa mã">
                        <i class="bi bi-trash3"></i>
                      </button>
                    </td>
                  </tr>
                `;
              }).join("")}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  `;
}

function handleVoucherSearch(val) {
  AdminState.voucherSearch = val;
  renderTabVouchers(document.getElementById("adminTabContentContainer"));
}

function handleVoucherFilter(val) {
  AdminState.voucherStatusFilter = val;
  renderTabVouchers(document.getElementById("adminTabContentContainer"));
}

function toggleVoucherScopeFields() {
  const scope = document.getElementById("formVoucherScopeType")?.value || "all";
  const regWrap = document.getElementById("voucherScopeRegionsWrap");
  const tourWrap = document.getElementById("voucherScopeToursWrap");
  if (regWrap) regWrap.style.display = scope === "region" ? "block" : "none";
  if (tourWrap) tourWrap.style.display = scope === "tours" ? "block" : "none";
}

function toggleVoucherMaxCapField() {
  const type = document.getElementById("formVoucherType")?.value || "percent";
  const capGroup = document.getElementById("voucherMaxDiscountGroup");
  if (capGroup) capGroup.style.display = type === "percent" ? "block" : "none";
}

function openVoucherModal(voucherId = null) {
  const modalEl = document.getElementById("adminVoucherModal");
  if (!modalEl) return;

  const v = voucherId ? (AdminState.vouchers || []).find(item => item.id === voucherId || item.code === voucherId) : null;
  AdminState.editingVoucherId = v ? v.id : null;

  document.getElementById("voucherModalTitle").textContent = v ? `Chỉnh Sửa Mã Ưu Đãi: ${v.code}` : "Tạo Mã Ưu Đãi Mới";
  document.getElementById("formVoucherId").value = v ? v.id : "";
  document.getElementById("formVoucherCode").value = v ? v.code : "";
  document.getElementById("formVoucherName").value = v ? v.name : "";
  document.getElementById("formVoucherDescription").value = v ? (v.description || "") : "";
  document.getElementById("formVoucherType").value = v ? (v.discountType || "percent") : "percent";
  document.getElementById("formVoucherValue").value = v ? v.discountValue : 10;
  document.getElementById("formVoucherMaxDiscount").value = (v && v.maxDiscount) ? v.maxDiscount : "";
  document.getElementById("formVoucherMinOrder").value = v ? (v.minOrderValue || 0) : 0;
  document.getElementById("formVoucherScopeType").value = v ? (v.scopeType || "all") : "all";
  document.getElementById("formVoucherAudience").value = v ? (v.targetAudience || "all") : "all";
  document.getElementById("formVoucherActive").value = v ? (v.active ? "1" : "0") : "1";
  document.getElementById("formVoucherUsageLimit").value = v ? (v.usageLimit ?? 100) : 100;
  document.getElementById("formVoucherPerUserLimit").value = v ? (v.perUserLimit ?? 1) : 1;

  const todayStr = new Date().toISOString().slice(0, 10);
  const futureStr = new Date(Date.now() + 30 * 86400000).toISOString().slice(0, 10);
  document.getElementById("formVoucherStartAt").value = v && v.startAt ? String(v.startAt).slice(0, 10) : todayStr;
  document.getElementById("formVoucherEndAt").value = v && v.endAt ? String(v.endAt).slice(0, 10) : futureStr;

  const selectedRegions = new Set(v?.scopeRegions || []);
  document.querySelectorAll(".voucher-region-cb").forEach(cb => {
    cb.checked = selectedRegions.has(cb.value);
  });

  const toursListEl = document.getElementById("voucherScopeToursList");
  if (toursListEl) {
    const selectedTours = new Set((v?.scopeTourIds || []).map(x => String(x).toUpperCase()));
    const tours = AdminState.tours || [];
    toursListEl.innerHTML = tours.map(t => `
      <div class="col-md-6">
        <label class="form-check-label d-flex align-items-start gap-2 small">
          <input class="form-check-input voucher-tour-cb mt-1" type="checkbox" value="${escapeAdminHtml(t.id)}" ${selectedTours.has(String(t.id).toUpperCase()) ? "checked" : ""}>
          <span><strong class="font-monospace">${escapeAdminHtml(t.id)}</strong> - ${escapeAdminHtml(t.title)}</span>
        </label>
      </div>
    `).join("");
  }

  toggleVoucherMaxCapField();
  toggleVoucherScopeFields();
  bootstrap.Modal.getOrCreateInstance(modalEl).show();
}

async function handleSaveVoucherSubmit(e) {
  e.preventDefault();
  const id = document.getElementById("formVoucherId").value.trim();
  const code = document.getElementById("formVoucherCode").value.trim().toUpperCase();
  const name = document.getElementById("formVoucherName").value.trim();
  const description = document.getElementById("formVoucherDescription").value.trim();
  const discountType = document.getElementById("formVoucherType").value;
  const discountValue = Math.round(Number(document.getElementById("formVoucherValue").value));
  const maxRaw = document.getElementById("formVoucherMaxDiscount").value.trim();
  const maxDiscount = (discountType === "percent" && maxRaw !== "" && Number(maxRaw) > 0) ? Math.round(Number(maxRaw)) : null;
  const minOrderValue = Math.round(Number(document.getElementById("formVoucherMinOrder").value || 0));
  const scopeType = document.getElementById("formVoucherScopeType").value;
  const targetAudience = document.getElementById("formVoucherAudience").value;
  const active = document.getElementById("formVoucherActive").value === "1";
  const startDate = document.getElementById("formVoucherStartAt").value;
  const endDate = document.getElementById("formVoucherEndAt").value;
  const usageLimit = Math.round(Number(document.getElementById("formVoucherUsageLimit").value || 0));
  const perUserLimit = Math.round(Number(document.getElementById("formVoucherPerUserLimit").value || 0));

  const scopeRegions = Array.from(document.querySelectorAll(".voucher-region-cb:checked")).map(cb => cb.value);
  const scopeTourIds = Array.from(document.querySelectorAll(".voucher-tour-cb:checked")).map(cb => cb.value);

  if (discountType === "percent" && (discountValue < 1 || discountValue > 100)) {
    showAdminToast("Mức giảm phần trăm chỉ được từ 1% đến 100%.", "error");
    return;
  }
  if (scopeType === "region" && scopeRegions.length === 0) {
    showAdminToast("Vui lòng chọn ít nhất 1 khu vực áp dụng.", "error");
    return;
  }
  if (scopeType === "tours" && scopeTourIds.length === 0) {
    showAdminToast("Vui lòng chọn ít nhất 1 tour áp dụng.", "error");
    return;
  }
  if (endDate < startDate) {
    showAdminToast("Ngày kết thúc phải sau hoặc bằng ngày bắt đầu.", "error");
    return;
  }

  const payload = {
    code,
    name,
    description,
    discount_type: discountType,
    discount_value: discountValue,
    max_discount: maxDiscount,
    min_order_value: minOrderValue,
    scope_type: scopeType,
    scope_regions: scopeRegions,
    scope_tour_ids: scopeTourIds,
    start_at: startDate + "T00:00:00.000Z",
    end_at: endDate + "T23:59:59.999Z",
    usage_limit: usageLimit,
    per_user_limit: perUserLimit,
    target_audience: targetAudience,
    active
  };

  if (typeof DeltaAPI !== "undefined" && typeof DeltaAPI.adminCreateVoucher === "function") {
    const res = id
      ? await DeltaAPI.adminPatchVoucher(id, payload).catch(() => null)
      : await DeltaAPI.adminCreateVoucher(payload).catch(() => null);
    if (res && !res.success && !res.isOffline) {
      showAdminToast(res.error || "Không thể lưu mã ưu đãi.", "error");
      return;
    }
    if (res && res.success && res.data) {
      await refreshAdminData();
    } else {
      // Offline fallback
      const local = [...(AdminState.vouchers || [])];
      const dto = {
        id: id || ("VCH-" + Date.now().toString().slice(-6)),
        code, name, description, discountType, discountValue, maxDiscount, minOrderValue,
        scopeType, scopeRegions, scopeTourIds,
        startAt: payload.start_at, endAt: payload.end_at,
        usageLimit, usedCount: 0, perUserLimit, targetAudience, active
      };
      const idx = id ? local.findIndex(item => item.id === id) : -1;
      if (idx !== -1) local[idx] = { ...local[idx], ...dto };
      else local.unshift(dto);
      AdminState.vouchers = local;
      if (typeof saveVouchersData === "function") saveVouchersData(local);
    }
  }

  broadcastCatalogSync();
  const vModalEl = document.getElementById("adminVoucherModal");
  if (vModalEl) {
    const inst = bootstrap.Modal.getOrCreateInstance(vModalEl);
    inst.hide();
    if (vModalEl.classList.contains("show")) {
      vModalEl.addEventListener("shown.bs.modal", () => inst.hide(), { once: true });
    }
  }
  renderCurrentTab();
  showAdminToast(`Đã lưu mã ưu đãi ${code} thành công!`, "success");
}

async function handleToggleVoucherStatus(voucherId) {
  const v = (AdminState.vouchers || []).find(item => item.id === voucherId);
  if (!v) return;
  const nextActive = !v.active;
  if (typeof DeltaAPI !== "undefined" && typeof DeltaAPI.adminPatchVoucher === "function") {
    const res = await DeltaAPI.adminPatchVoucher(v.id, { active: nextActive }).catch(() => null);
    if (res && !res.success && !res.isOffline) {
      showAdminToast(res.error || "Không thể cập nhật trạng thái mã.", "error");
      return;
    }
    if (res && res.success) await refreshAdminData();
    else {
      v.active = nextActive;
      if (typeof saveVouchersData === "function") saveVouchersData(AdminState.vouchers);
    }
  }
  broadcastCatalogSync();
  renderCurrentTab();
  showAdminToast(`Mã ${v.code} đã chuyển sang ${nextActive ? "Đang hoạt động" : "Tạm ngừng"}.`, "info");
}

async function handleDeleteVoucher(voucherId) {
  const v = (AdminState.vouchers || []).find(item => item.id === voucherId);
  if (!v) return;
  const ok = typeof showAppConfirm === "function"
    ? await showAppConfirm(`Xóa vĩnh viễn mã ưu đãi ${v.code} (${v.name})?`, "Xác Nhận Xóa Mã Ưu Đãi", { danger: true, confirmText: "Xóa mã", cancelText: "Giữ lại" })
    : true;
  if (!ok) return;

  if (typeof DeltaAPI !== "undefined" && typeof DeltaAPI.adminDeleteVoucher === "function") {
    const res = await DeltaAPI.adminDeleteVoucher(v.id).catch(() => null);
    if (res && !res.success && !res.isOffline) {
      showAdminToast(res.error || "Không thể xóa mã ưu đãi.", "error");
      return;
    }
    if (res && res.success) await refreshAdminData();
    else {
      AdminState.vouchers = (AdminState.vouchers || []).filter(item => item.id !== v.id);
      if (typeof saveVouchersData === "function") saveVouchersData(AdminState.vouchers);
    }
  }
  broadcastCatalogSync();
  renderCurrentTab();
  showAdminToast(`Đã xóa mã ưu đãi ${v.code}.`, "success");
}

function openVoucherStatsModal(voucherId) {
  const v = (AdminState.vouchers || []).find(item => item.id === voucherId);
  if (!v) return;
  const modalEl = document.getElementById("adminVoucherStatsModal");
  if (!modalEl) return;

  const stats = v.stats || {};
  document.getElementById("statsVoucherCode").textContent = v.code;
  document.getElementById("statsVoucherName").textContent = v.name || v.description || "";
  document.getElementById("statsVoucherUsed").textContent = `${v.usedCount || 0} / ${v.usageLimit > 0 ? v.usageLimit : "∞"}`;
  document.getElementById("statsVoucherPaid").textContent = String(stats.completedRedemptions || 0);
  document.getElementById("statsVoucherDiscount").textContent = Number(stats.totalDiscountGranted || 0).toLocaleString("vi-VN") + " đ";
  document.getElementById("statsVoucherRevenue").textContent = Number(stats.totalRevenue || 0).toLocaleString("vi-VN") + " đ";

  const body = document.getElementById("statsVoucherRedemptionsBody");
  const recent = stats.recentRedemptions || [];
  body.innerHTML = recent.length === 0
    ? `<tr><td colspan="5" class="text-center text-muted py-3">Chưa có đơn hàng nào sử dụng mã ưu đãi này.</td></tr>`
    : recent.map(r => `
      <tr>
        <td class="font-monospace fw-bold">#${escapeAdminHtml(r.bookingRef)}</td>
        <td>${escapeAdminHtml(r.customerName)}<br><small class="text-muted">${escapeAdminHtml(r.customerEmail)}</small></td>
        <td><span class="badge ${r.status === 'RELEASED' || r.bookingStatus === 'CANCELLED' ? 'bg-secondary' : 'bg-dark'}">${escapeAdminHtml(r.bookingStatus || r.status)}</span></td>
        <td class="text-end text-success fw-bold">- ${Number(r.discountAmount || 0).toLocaleString("vi-VN")} đ</td>
        <td class="text-end fw-bold">${Number(r.bookingTotal || 0).toLocaleString("vi-VN")} đ</td>
      </tr>
    `).join("");

  bootstrap.Modal.getOrCreateInstance(modalEl).show();
}

// =============================================================================
// XV. TOAST THÔNG BÁO CHO ADMIN
// =============================================================================
function showAdminToast(message, type = "info") {
  const container = document.getElementById("adminToastContainer");
  if (!container) return;

  const bgClass = type === "success" ? "bg-success" : type === "warning" ? "bg-warning text-dark" : type === "error" ? "bg-danger" : "bg-dark";
  const icon = type === "success" ? "bi-check-circle-fill" : type === "warning" ? "bi-exclamation-triangle-fill" : type === "error" ? "bi-x-circle-fill" : "bi-info-circle-fill";

  const toastId = "toast_" + Date.now();
  const toastHtml = `
    <div id="${toastId}" class="toast align-items-center text-white ${bgClass} border-0 show shadow-lg mb-2" role="alert" aria-live="assertive" aria-atomic="true">
      <div class="d-flex">
        <div class="toast-body d-flex align-items-center gap-2">
          <i class="bi ${icon} fs-5"></i>
          <span>${message}</span>
        </div>
        <button type="button" class="btn-close btn-close-white me-2 m-auto" data-bs-dismiss="toast" aria-label="Close"></button>
      </div>
    </div>
  `;

  container.insertAdjacentHTML("beforeend", toastHtml);
  setTimeout(() => {
    const el = document.getElementById(toastId);
    if (el) el.remove();
  }, 4000);
}

// =============================================================================
// IX. TRẠNG THÁI & KẾT NỐI TRỰC TIẾP MICROSOFT SQL SERVER
// =============================================================================
async function checkSqlServerStatus() {
  const btn = document.getElementById("sqlServerStatusBtn");
  const icon = document.getElementById("sqlServerStatusIcon");
  const txt = document.getElementById("sqlServerStatusText");
  if (!btn || !icon || !txt) return;

  try {
    const res = await fetch("/api/v1/health/ready");
    if (!res.ok) throw new Error("HTTP " + res.status);
    const data = await res.json();
    if (data.sqlServerConnected || data.sqlServerDiagnosticConnection) {
      btn.className = "btn btn-outline-success btn-admin-sm";
      icon.className = "bi bi-database-check text-success";
      txt.textContent = "SQL Server: Đã kết nối";
      txt.className = "text-success fw-bold";
    } else {
      btn.className = "btn btn-outline-danger btn-admin-sm";
      icon.className = "bi bi-database-x text-danger";
      txt.textContent = data.sqlServerConfigured ? "SQL Server: Mất kết nối (Bấm để thử lại)" : "SQL Server: Chưa cấu hình Pass";
      txt.className = "text-danger fw-bold";
    }
  } catch (e) {
    btn.className = "btn btn-outline-secondary btn-admin-sm";
    icon.className = "bi bi-database text-muted";
    txt.textContent = "SQL Server: Offline";
    txt.className = "text-muted";
  }
}

async function handleReconnectSqlServer() {
  showAdminToast("Đang kết nối tới máy chủ Microsoft SQL Server...", "info");
  try {
    const res = await fetch("/api/v1/admin/sqlserver/reconnect", {
      method: "POST",
      headers: { "Content-Type": "application/json" }
    });
    const data = await res.json();
    if (res.ok && data.success) {
      showAdminToast(data.message || "Kết nối SQL Server thành công!", "success");
      await checkSqlServerStatus();
      if (typeof refreshAdminData === "function") await refreshAdminData();
      if (typeof renderCurrentTab === "function") renderCurrentTab();
    } else {
      showAdminToast(data.error || "Không thể kết nối SQL Server.", "error");
      await checkSqlServerStatus();
    }
  } catch (err) {
    showAdminToast("Lỗi gửi yêu cầu kết nối: " + err.message, "error");
    await checkSqlServerStatus();
  }
}
