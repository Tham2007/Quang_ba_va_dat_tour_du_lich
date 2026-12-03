const express = require("express");
const https = require("https");
const repository = require("../../database/sqlserver_repository");
const { tourAvailableSeats, tourSchedules, publicTour } = require("../../utils/formatters");

async function queryGroqChat(messages) {
  const apiKey = process.env.GROQ_API_KEY || "";
  if (!apiKey) throw new Error("Chưa cấu hình GROQ_API_KEY");

  const requestBody = JSON.stringify({
    model: "openai/gpt-oss-120b",
    messages,
    temperature: 0.3,
    max_tokens: 800
  });

  return new Promise((resolve, reject) => {
    const req = https.request({
      hostname: "api.groq.com",
      path: "/openai/v1/chat/completions",
      method: "POST",
      headers: {
        "Authorization": `Bearer ${apiKey}`,
        "Content-Type": "application/json",
        "Content-Length": Buffer.byteLength(requestBody)
      },
      timeout: 12000
    }, (res) => {
      // Ghép Buffer trước khi decode UTF-8 để tránh lỗi vỡ ký tự tiếng Việt khi chunk cắt ngang ký tự đa byte
      const chunks = [];
      res.on("data", chunk => chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)));
      res.on("end", () => {
        try {
          const data = Buffer.concat(chunks).toString("utf8");
          const json = JSON.parse(data);
          if (json.choices && json.choices[0] && json.choices[0].message) {
            resolve(json.choices[0].message.content || "");
          } else {
            reject(new Error(json.error?.message || "Invalid AI response"));
          }
        } catch (e) {
          reject(e);
        }
      });
    });

    req.on("error", reject);
    req.on("timeout", () => {
      req.destroy();
      reject(new Error("Groq API Timeout"));
    });
    req.write(requestBody);
    req.end();
  });
}

function normalizeVietnamese(str) {
  return String(str || "")
    .toLowerCase()
    .replace(/[đĐ]/g, "d")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .trim();
}

function findTourInText(text, allTours) {
  if (!text) return null;
  const lower = text.toLowerCase();
  const norm = normalizeVietnamese(text);

  for (const t of allTours) {
    if (lower.includes(String(t.id).toLowerCase())) return t;
  }

  const keywords = [
    { keys: ["ha long", "lan ha"], slug: "ha-long" },
    { keys: ["da nang", "ba na", "cau vang", "hoi an"], slug: "da-nang" },
    { keys: ["phu quoc", "hon thom"], slug: "phu-quoc" },
    { keys: ["sapa", "sa pa", "fansipan"], slug: "sapa" },
    { keys: ["ha giang", "ma pi leng", "dong van"], slug: "ha-giang" },
    { keys: ["cao bang", "ban gioc", "pac bo"], slug: "cao-bang" },
    { keys: ["moc chau", "thac dai yem", "doi che trai tim"], slug: "moc-chau" },
    { keys: ["can tho", "mien tay", "cho noi cai rang", "tra su"], slug: "can-tho" },
    { keys: ["ninh binh", "trang an", "bai dinh"], slug: "ninh-binh" },
    { keys: ["da lat", "cau dat"], slug: "da-lat" },
    { keys: ["nha trang", "hon tam", "vinh san ho"], slug: "nha-trang" },
    { keys: ["hue", "dai noi", "khai dinh"], slug: "hue" },
    { keys: ["quy nhon", "eo gio", "ky co"], slug: "quy-nhon" },
    { keys: ["phu yen", "ghenh da dia"], slug: "phu-yen" },
    { keys: ["tay ninh", "nui ba den"], slug: "tay-ninh" },
    { keys: ["con dao"], slug: "con-dao" }
  ];

  for (const kw of keywords) {
    if (kw.keys.some(k => norm.includes(k))) {
      const match = allTours.find(t =>
        (t.slug && t.slug.includes(kw.slug)) ||
        (t.title && kw.keys.some(k => normalizeVietnamese(t.title).includes(k)))
      );
      if (match) return match;
    }
  }

  for (const t of allTours) {
    if (norm.includes(normalizeVietnamese(t.title))) return t;
  }

  return null;
}

function parseSearchCriteria(rawMsg) {
  const norm = normalizeVietnamese(rawMsg);

  // Số người: "4 nguoi", "2 khach", "cho 5 nguoi"
  let guestCount = null;
  const guestMatch = norm.match(/\b(\d{1,3})\s*(nguoi|khach|pax|member|thanh vien|adults?|people|persons?)\b/);
  if (guestMatch) {
    guestCount = Math.max(1, parseInt(guestMatch[1], 10));
  }

  // Ngân sách: "duoi 5 trieu", "5tr", "3-6 trieu", "tam 4 trieu", "5000000"
  let maxBudget = null;
  let minBudget = null;
  const rangeMatch = norm.match(/(\d+(?:[.,]\d+)?)\s*(?:den|-|~)\s*(\d+(?:[.,]\d+)?)\s*(trieu|tr|m)\b/);
  if (rangeMatch) {
    minBudget = Math.round(parseFloat(rangeMatch[1].replace(",", ".")) * 1_000_000);
    maxBudget = Math.round(parseFloat(rangeMatch[2].replace(",", ".")) * 1_000_000);
  } else {
    const singleTrMatch = norm.match(/(duoi|toi da|tam|khoang|gia|tu|tren)?\s*(\d+(?:[.,]\d+)?)\s*(trieu|tr)\b/);
    if (singleTrMatch) {
      const amount = Math.round(parseFloat(singleTrMatch[2].replace(",", ".")) * 1_000_000);
      if (singleTrMatch[1] === "tren" || singleTrMatch[1] === "tu") {
        minBudget = amount;
      } else if (singleTrMatch[1] === "duoi" || singleTrMatch[1] === "toi da") {
        maxBudget = amount;
      } else {
        maxBudget = Math.round(amount * 1.2);
      }
    } else {
      const vndMatch = norm.match(/\b(\d{6,9})\s*(d|dong|vnd)?\b/);
      if (vndMatch) {
        maxBudget = parseInt(vndMatch[1], 10);
      }
    }
  }

  let region = null;
  if (/\b(mien bac|bac bo|north)\b/.test(norm)) region = "north";
  else if (/\b(mien trung|trung bo|central)\b/.test(norm)) region = "central";
  else if (/\b(mien nam|nam bo|south)\b/.test(norm)) region = "south";

  return { guestCount, minBudget, maxBudget, region };
}

function cleanAssistantAnswer(text) {
  return String(text || "")
    .replace(/\[RECOMMENDED_TOURS:[^\]]*\]/gi, "")
    .replace(/<br\s*\/?>/gi, "\n")
    .trim();
}

function createAssistantRouter() {
  const router = express.Router();

  router.post("/api/v1/assistant/chat", async (req, res) => {
    const rawMsg = ((req.body && req.body.message) || "").trim();
    const history = Array.isArray(req.body.history) ? req.body.history : (Array.isArray(req.body.messages) ? req.body.messages : []);
    const currentTourId = req.body.currentTourId || req.body.current_tour_id;
    const clientLang = req.body.lang || (typeof req.headers["accept-language"] === "string" && req.headers["accept-language"].startsWith("en") ? "en" : "vi");
    const normMsg = normalizeVietnamese(rawMsg);

    const isEn = clientLang === "en" || (/^[a-zA-Z0-9\s.,?!'"-:;()]+$/.test(rawMsg) && (
      /\b(the|is|are|how|much|tour|tours|trip|price|cost|where|what|when|hello|hi|good|can|you|recommend|book|booking|schedule|itinerary)\b/i.test(rawMsg)
    ));

    // 1. CHẶN CÂU HỎI LẠC ĐỀ / TỤC TĨU / NGOÀI PHẠM VI DU LỊCH
    const isOffTopic = /(nguoi yeu|ban gai|ban trai|crush|tan gai|tan trai|tinh yeu|hen ho|chia tay|toan|giai toan|phuong trinh|vat ly|hoa hoc|bai tap|lap trinh|viet code|python|javascript|code|benh|thuoc|trieu chung|kham benh|chinh tri|chien tranh|dating|girlfriend|boyfriend|breakup|math|physics|chemistry|homework|coding|bu lon|dit me|du ma|vai lon|cac|sex|xxx|porn)/i.test(normMsg);
    if (isOffTopic) {
      return res.json({
        answer: isEn
          ? "I apologize, but as Delta Travel's AI Concierge, I am exclusively dedicated to assisting with travel tours, vacation itineraries, pricing, and booking services for Delta Travel in Vietnam. I cannot respond to topics outside of travel and tourism."
          : "Dạ xin lỗi bạn, tôi là Trợ lý AI Concierge của Delta Travel, tôi chỉ hỗ trợ tư vấn về tour du lịch, lịch trình, giá vé và dịch vụ đặt tour của Delta Travel tại Việt Nam. Tôi không thể tư vấn các nội dung ngoài phạm vi du lịch ạ.",
        suggestedTours: [],
        mode: "smart_concierge",
        source: "Delta Travel Guardrail"
      });
    }

    // 2. HƯỚNG DẪN CHỨC NĂNG WEBSITE
    const isWebGuide = /(lam sao de dat|cach dat|dat ve the nao|huong dan dat|thanh toan the nao|phuong thuc thanh toan|huy tour the nao|doi ngay|dang ky tai khoan|dang nhap|how to book|how to pay|payment methods|cancel tour)/i.test(normMsg);
    if (isWebGuide) {
      let guideAnswer = "";
      if (/dat|book/i.test(normMsg)) {
        guideAnswer = isEn
          ? "To book a tour on Delta Travel:\n1. Choose your preferred tour and click 'Book Now'.\n2. Select your Departure Date and number of guests (Adults, Children).\n3. Fill in Lead Guest contact information.\n4. Choose payment via VietQR MBBank or Card/Cash.\n5. Click 'Confirm Booking' to receive your instant E-Ticket!"
          : "Để đặt tour trên Delta Travel:\n1. Chọn tour ưng ý và bấm 'Đặt ngay'.\n2. Chọn Ngày khởi hành phù hợp và số lượng khách (Người lớn, Trẻ em).\n3. Điền thông tin người đại diện đặt vé.\n4. Chọn phương thức thanh toán VietQR MBBank hoặc Thẻ/Tiền mặt.\n5. Nhấn 'Xác nhận đặt tour' để nhận Vé Điện Tử (E-Ticket) ngay lập tức!";
      } else if (/thanh toan|pay/i.test(normMsg)) {
        guideAnswer = isEn
          ? "Delta Travel supports official VietQR fast bank transfer (MBBank - Account 0325536936, Account Holder: LE VAN AN), Domestic/International ATM & Visa cards, or direct cash payment at Delta Travel offices."
          : "Delta Travel hỗ trợ thanh toán chuyển khoản nhanh qua mã VietQR chuẩn NAPAS 247 (MBBank - STK 0325536936, Chủ TK LE VAN AN), thẻ ATM/Visa nội địa & quốc tế, hoặc thanh toán tiền mặt tại quầy giao dịch.";
      } else {
        guideAnswer = isEn
          ? "You can track and manage your bookings anytime under 'My Bookings' on the top navigation bar."
          : "Quý khách có thể xem, tải vé điện tử hoặc quản lý các đơn đặt tại mục 'Đơn của tôi' trên thanh điều hướng.";
      }
      return res.json({
        answer: guideAnswer,
        suggestedTours: [],
        mode: "smart_concierge",
        source: "Delta Travel Help Center"
      });
    }

    const isGreeting = /^(chao|xin chao|hello|hi|hey|good morning|ban la ai|alo)\b/i.test(normMsg) && rawMsg.length < 30;
    if (isGreeting) {
      return res.json({
        answer: isEn
          ? "Welcome to Delta Travel! 👋 I am your dedicated AI Concierge. Please let me know your preferred destination, number of guests, or budget so I can recommend the most suitable tours for you."
          : "Kính chào Quý khách! 👋 Tôi là Trợ lý AI Concierge của Delta Travel. Bạn đang muốn đi đâu, đi khoảng mấy người hoặc ngân sách tầm bao nhiêu để tôi gợi ý tour phù hợp nhất nhé?",
        suggestedTours: [],
        mode: "smart_concierge",
        source: "Delta Travel Concierge"
      });
    }

    // 3. TRUY VẤN DỮ LIỆU TOUR THỰC TẾ & NHẬN DIỆN Ý ĐỊNH DU LỊCH
    let allActiveTours;
    try {
      allActiveTours = await repository.listTours({ activeOnly: true, includeSchedules: true });
    } catch (error) {
      return res.status(503).json({ detail: "Không thể truy vấn danh mục tour trên SQL Server: " + error.message });
    }
    let matchedTour = findTourInText(rawMsg, allActiveTours);
    const criteria = parseSearchCriteria(rawMsg);

    const isFollowUp = /(tour nay|tour do|chuyen nay|gia bao nhieu|may ngay|thoi gian|lich trinh|don o dau|phuong tien|con bao nhieu cho|con cho khong|bao tien|this tour|how much|itinerary)/i.test(normMsg);
    if (!matchedTour && isFollowUp) {
      if (currentTourId) {
        matchedTour = allActiveTours.find(t => String(t.id).toUpperCase() === String(currentTourId).toUpperCase());
      }
      if (!matchedTour && history.length > 0) {
        for (let i = history.length - 1; i >= 0; i--) {
          const hTour = findTourInText(history[i]?.content || "", allActiveTours);
          if (hTour) {
            matchedTour = hTour;
            break;
          }
        }
      }
    }

    const hasTravelIntent = Boolean(
      matchedTour ||
      criteria.guestCount ||
      criteria.minBudget ||
      criteria.maxBudget ||
      criteria.region ||
      /(tour|du lich|nghi duong|chuyen di|khoi hanh|lich trinh|diem den|dia diem|gia|ngan sach|tam tien|trieu|nguoi|khach|gia dinh|cap doi|nhom|bien|nui|dao|nghi le|dat ve|dat cho|tu van|goi y|tim|khach san|may bay|travel|trip|vacation|holiday|price|budget|guest|people|itinerary|recommend|book)/i.test(normMsg)
    );

    // Nếu câu hỏi không mang ý định hỏi về tour / du lịch / giá cả / số người -> TỪ CHỐI LỊCH SỰ, KHÔNG GỢI Ý TOUR
    if (!hasTravelIntent) {
      return res.json({
        answer: isEn
          ? "I only assist with Delta Travel tours, itineraries, pricing, and bookings. If you need a tour recommendation, please tell me your destination (e.g. Da Nang, Ha Long), number of guests, or budget!"
          : "Dạ tôi chỉ chuyên hỗ trợ tư vấn về tour du lịch, giá vé, lịch trình và đặt chỗ tại Delta Travel thôi ạ. Nếu bạn cần tìm tour, hãy cho tôi biết điểm đến (ví dụ: tour đi Đà Nẵng), số người đi hoặc mức giá mong muốn để tôi gợi ý chính xác nhé!",
        suggestedTours: [],
        mode: "smart_concierge",
        source: "Delta Travel Guardrail"
      });
    }

    // A. TRƯỜNG HỢP HỎI 1 TOUR CỤ THỂ HOẶC CÂU HỎI TIẾP NỐI
    if (matchedTour) {
      const seats = await tourAvailableSeats(matchedTour);
      const schedules = await tourSchedules(matchedTour.id, matchedTour.preloaded_schedules);
      const nextDep = schedules[0] ? new Date(schedules[0].departureAt).toLocaleDateString(isEn ? "en-US" : "vi-VN") : "Khởi hành hàng tuần";
      const priceFormatted = Number(matchedTour.price).toLocaleString("vi-VN") + " VND";
      const groupNote = criteria.guestCount
        ? `\n- Khách hàng hỏi cho ${criteria.guestCount} người (ước tính tạm tính người lớn: ${(Number(matchedTour.price) * criteria.guestCount).toLocaleString("vi-VN")} VND, chưa gồm VAT 10%).`
        : "";

      const singleTourContext = `DỮ LIỆU CHÍNH THỨC CỦA TOUR ĐANG ĐƯỢC HỎI TỪ DATABASE DELTA TRAVEL:
- Mã Tour: ${matchedTour.id}
- Tên Tour: ${matchedTour.title}
- Giá trọn gói: ${priceFormatted}/khách
- Thời lượng: ${matchedTour.duration || "3N2Đ"}
- Điểm đón khách: ${matchedTour.departure || "Hà Nội / TP.HCM"}
- Phương tiện: ${matchedTour.transport || "Xe du lịch đời mới"}
- Số chỗ mở bán còn lại: ${seats} chỗ
- Lịch khởi hành gần nhất: ${nextDep}
- Mô tả chi tiết: ${matchedTour.description || matchedTour.title}${groupNote}`;

      const systemPrompt = `Bạn là Trợ lý AI Concierge độc quyền của Delta Travel.
Khách hàng đang hỏi cụ thể về DUY NHẤT tour sau đây:
${singleTourContext}

QUY TẮC BẮT BUỘC:
1. Bạn CHỈ ĐƯỢC TƯ VẤN THÔNG TIN VỀ TOUR NÀY. Tuyệt đối KHÔNG tự ý liệt kê hay gợi ý thêm tour khác!
2. Thông tin (giá, số chỗ còn lại, ngày đi, lịch trình, xe đưa đón) PHẢI LẤY CHÍNH XÁC 100% từ dữ liệu trên, không tự bịa đặt.
3. Trình bày gọn gàng bằng văn bản thuần và gạch đầu dòng (- hoặc •), có thể dùng **in đậm**. TUYỆT ĐỐI KHÔNG dùng bảng Markdown (|---|), KHÔNG dùng tiêu đề ###, KHÔNG dùng thẻ HTML (<br>).
4. Ngôn ngữ: ${isEn ? "Reply in 100% professional English." : "Trả lời hoàn toàn bằng tiếng Việt lịch sự, thân thiện."}`;

      let answer = "";
      try {
        const messages = [
          { role: "system", content: systemPrompt },
          ...history.slice(-4).map(h => ({ role: h.role === "user" ? "user" : "assistant", content: String(h.content || "") })),
          { role: "user", content: rawMsg }
        ];
        answer = await queryGroqChat(messages);
      } catch (err) {
        console.warn("Groq AI lỗi, chuyển sang cấu trúc trả lời trực tiếp:", err.message);
        answer = isEn
          ? `Here are the details for **${matchedTour.title}** (${matchedTour.id}):\n- **Package Price**: ${priceFormatted}/person\n- **Duration**: ${matchedTour.duration}\n- **Pick-up**: ${matchedTour.departure}\n- **Transport**: ${matchedTour.transport}\n- **Available Seats**: ${seats} seats remaining\n- **Next Departure**: ${nextDep}`
          : `Dưới đây là thông tin chi tiết về **${matchedTour.title}** (Mã: ${matchedTour.id}):\n- **Giá trọn gói**: ${priceFormatted}/khách\n- **Thời lượng**: ${matchedTour.duration}\n- **Điểm đón**: ${matchedTour.departure}\n- **Phương tiện**: ${matchedTour.transport}\n- **Số chỗ còn lại**: ${seats} chỗ\n- **Khởi hành gần nhất**: ${nextDep}`;
      }

      return res.json({
        answer: cleanAssistantAnswer(answer),
        suggestedTours: [await publicTour(matchedTour)],
        mode: "smart_concierge",
        source: "Delta Travel Live Database"
      });
    }

    // B. TRƯỜNG HỢP TÌM KIẾM / GỢI Ý TOUR THEO TIÊU CHÍ (VÙNG MIỀN, GIÁ CẢ, SỐ NGƯỜI)
    let filteredTours = [...allActiveTours];
    if (criteria.region) {
      filteredTours = filteredTours.filter(t => t.region === criteria.region);
    }
    if (criteria.maxBudget) {
      const budgetMatches = filteredTours.filter(t => Number(t.price) <= criteria.maxBudget);
      if (budgetMatches.length > 0) filteredTours = budgetMatches;
    }
    if (criteria.minBudget) {
      const minMatches = filteredTours.filter(t => Number(t.price) >= criteria.minBudget);
      if (minMatches.length > 0) filteredTours = minMatches;
    }
    if (criteria.guestCount) {
      const availability = await Promise.all(filteredTours.map(async tour => ({
        tour,
        seats: await tourAvailableSeats(tour)
      })));
      const seatMatches = availability.filter(item => item.seats >= criteria.guestCount).map(item => item.tour);
      if (seatMatches.length > 0) filteredTours = seatMatches;
    }

    // Sắp xếp ưu tiên giá gần ngân sách hoặc phổ biến
    const relevantTours = filteredTours.slice(0, 3);
    const criteriaSummary = [
      criteria.region ? `Khu vực: ${criteria.region}` : null,
      criteria.guestCount ? `Số khách: ${criteria.guestCount} người` : null,
      criteria.maxBudget ? `Ngân sách tối đa: ${criteria.maxBudget.toLocaleString("vi-VN")} VND/khách` : null,
      criteria.minBudget ? `Ngân sách từ: ${criteria.minBudget.toLocaleString("vi-VN")} VND/khách` : null
    ].filter(Boolean).join(" | ");

    const catalogSummary = (await Promise.all(relevantTours.map(async tour =>
      `- [${tour.id}] ${tour.title} | Giá: ${Number(tour.price).toLocaleString("vi-VN")} đ | Thời gian: ${tour.duration} | Chỗ còn: ${await tourAvailableSeats(tour)} chỗ`
    ))).join("\n");

    const generalSystemPrompt = `Bạn là Trợ lý AI Concierge của Delta Travel.
${criteriaSummary ? `NHU CẦU KHÁCH HÀNG: ${criteriaSummary}\n` : ""}DỮ LIỆU TOUR PHÙ HỢP:
${catalogSummary}

QUY TẮC:
1. Chỉ tư vấn dựa trên danh sách tour thực tế ở trên. Không bịa đặt thông tin.
2. Nếu khách có nêu số người hoặc ngân sách, hãy tính ước lượng chi phí phù hợp cho họ.
3. Trình bày bằng gạch đầu dòng (- hoặc •) và **in đậm**. TUYỆT ĐỐI KHÔNG dùng bảng Markdown (|---|), KHÔNG dùng tiêu đề ###, KHÔNG dùng thẻ HTML (<br>).
4. Ngôn ngữ: ${isEn ? "Reply strictly in 100% natural English." : "Trả lời bằng tiếng Việt lịch sự, thân thiện."}`;

    let answer = "";
    try {
      answer = await queryGroqChat([
        { role: "system", content: generalSystemPrompt },
        ...history.slice(-4).map(h => ({ role: h.role === "user" ? "user" : "assistant", content: String(h.content || "") })),
        { role: "user", content: rawMsg }
      ]);
    } catch (_) {
      answer = isEn
        ? "Here are the matching vacation packages with real-time availability. Click any tour card below to view full itinerary or book now!"
        : "Dưới đây là các tour phù hợp nhất với nhu cầu của bạn. Bạn có thể bấm vào thẻ tour bên dưới để xem lịch trình hoặc đặt giữ chỗ ngay!";
    }

    res.json({
      answer: cleanAssistantAnswer(answer),
      suggestedTours: await Promise.all(relevantTours.map(publicTour)),
      mode: "smart_concierge",
      source: "Delta Travel Catalog"
    });
  });

  return router;
}

module.exports = { createAssistantRouter, queryGroqChat, findTourInText };
