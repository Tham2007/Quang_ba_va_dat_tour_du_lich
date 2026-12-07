import { jsonResponse } from "./http.js";
import { publicTour, tourDepartureStatus } from "./formatters.js";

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
  let guestCount = null;
  const guestMatch = norm.match(/\b(\d{1,3})\s*(nguoi|khach|pax|member|thanh vien|adults?|people|persons?)\b/);
  if (guestMatch) guestCount = Math.max(1, parseInt(guestMatch[1], 10));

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
      if (singleTrMatch[1] === "tren" || singleTrMatch[1] === "tu") minBudget = amount;
      else if (singleTrMatch[1] === "duoi" || singleTrMatch[1] === "toi da") maxBudget = amount;
      else maxBudget = Math.round(amount * 1.2);
    } else {
      const vndMatch = norm.match(/\b(\d{6,9})\s*(d|dong|vnd)?\b/);
      if (vndMatch) maxBudget = parseInt(vndMatch[1], 10);
    }
  }

  let region = null;
  if (/\b(mien bac|bac bo|north)\b/.test(norm)) region = "north";
  else if (/\b(mien trung|trung bo|central)\b/.test(norm)) region = "central";
  else if (/\b(mien nam|nam bo|south)\b/.test(norm)) region = "south";
  return { guestCount, minBudget, maxBudget, region };
}

async function queryGroqChat(env, messages) {
  const apiKey = env?.GROQ_API_KEY || "";
  if (!apiKey) throw new Error("Chưa cấu hình GROQ_API_KEY");
  const res = await fetch("https://api.groq.com/openai/v1/chat/completions", {
    method: "POST",
    headers: {
      "Authorization": `Bearer ${apiKey}`,
      "Content-Type": "application/json"
    },
    body: JSON.stringify({
      model: "openai/gpt-oss-120b",
      messages,
      temperature: 0.3,
      max_tokens: 800
    })
  });
  const json = await res.json();
  if (json.choices && json.choices[0] && json.choices[0].message) {
    return json.choices[0].message.content || "";
  }
  throw new Error(json.error?.message || "Invalid AI response");
}

export async function handleAssistantChat(db, env, request, body) {
  const rawMsg = ((body && body.message) || "").trim();
  const history = Array.isArray(body?.history) ? body.history : (Array.isArray(body?.messages) ? body.messages : []);
  const currentTourId = body?.currentTourId || body?.current_tour_id;
  const acceptLang = request.headers.get("accept-language") || "";
  const clientLang = body?.lang || (acceptLang.startsWith("en") ? "en" : "vi");
  const normMsg = normalizeVietnamese(rawMsg);

  const isEn = clientLang === "en" || (/^[a-zA-Z0-9\s.,?!'"-:;()]+$/.test(rawMsg) && (
    /\b(the|is|are|how|much|tour|tours|trip|price|cost|where|what|when|hello|hi|good|can|you|recommend|book|booking|schedule|itinerary)\b/i.test(rawMsg)
  ));

  const isOffTopic = /(nguoi yeu|ban gai|ban trai|crush|tan gai|tan trai|tinh yeu|hen ho|chia tay|toan|giai toan|phuong trinh|vat ly|hoa hoc|bai tap|lap trinh|viet code|python|javascript|code|benh|thuoc|trieu chung|kham benh|chinh tri|chien tranh|dating|girlfriend|boyfriend|breakup|math|physics|chemistry|homework|coding|bu lon|dit me|du ma|vai lon|cac|sex|xxx|porn)/i.test(normMsg);
  if (isOffTopic) {
    return jsonResponse({
      answer: isEn
        ? "I apologize, but as Delta Travel's AI Concierge, I am exclusively dedicated to assisting with travel tours, vacation itineraries, pricing, and booking services for Delta Travel in Vietnam."
        : "Dạ xin lỗi bạn, tôi là Trợ lý AI Concierge của Delta Travel, tôi chỉ hỗ trợ tư vấn về tour du lịch, lịch trình, giá vé và dịch vụ đặt tour của Delta Travel tại Việt Nam. Tôi không thể tư vấn các nội dung ngoài phạm vi du lịch ạ.",
      suggestedTours: [],
      mode: "smart_concierge",
      source: "Delta Travel Guardrail"
    });
  }

  const toursRes = await db.prepare("SELECT * FROM tours WHERE active = 1").all();
  const allActiveTours = toursRes.results || [];
  let matchedTour = findTourInText(rawMsg, allActiveTours);
  const criteria = parseSearchCriteria(rawMsg);

  const isFollowUp = /(tour nay|tour do|chuyen nay|gia bao nhieu|may ngay|thoi gian|lich trinh|don o dau|phuong tien|con bao nhieu cho|con cho khong|bao tien|this tour|how much|itinerary)/i.test(normMsg);
  if (!matchedTour && isFollowUp && currentTourId) {
    matchedTour = allActiveTours.find(t => String(t.id).toUpperCase() === String(currentTourId).toUpperCase());
  }

  const isGreeting = /^(chao|xin chao|hello|hi|hey|good morning|ban la ai|alo)\b/i.test(normMsg) && rawMsg.length < 30;
  if (isGreeting) {
    return jsonResponse({
      answer: isEn
        ? "Welcome to Delta Travel! 👋 I am your dedicated AI Concierge. Please let me know your preferred destination, number of guests, or budget so I can recommend the most suitable tours for you."
        : "Kính chào Quý khách! 👋 Tôi là Trợ lý AI Concierge của Delta Travel. Bạn đang muốn đi đâu, đi khoảng mấy người hoặc ngân sách tầm bao nhiêu để tôi gợi ý tour phù hợp nhất nhé?",
      suggestedTours: [],
      mode: "smart_concierge",
      source: "Delta Travel Concierge"
    });
  }

  const hasTravelIntent = Boolean(
    matchedTour || criteria.guestCount || criteria.minBudget || criteria.maxBudget || criteria.region ||
    /(tour|du lich|nghi duong|chuyen di|khoi hanh|lich trinh|diem den|dia diem|gia|ngan sach|tam tien|trieu|nguoi|khach|gia dinh|cap doi|nhom|bien|nui|dao|nghi le|dat ve|dat cho|tu van|goi y|tim|khach san|may bay|travel|trip|vacation|holiday|price|budget|guest|people|itinerary|recommend|book)/i.test(normMsg)
  );

  if (!hasTravelIntent) {
    return jsonResponse({
      answer: isEn
        ? "I only assist with Delta Travel tours, itineraries, pricing, and bookings. Please tell me your destination, number of guests, or budget!"
        : "Dạ tôi chỉ chuyên hỗ trợ tư vấn về tour du lịch, giá vé, lịch trình và đặt chỗ tại Delta Travel thôi ạ. Nếu bạn cần tìm tour, hãy cho tôi biết điểm đến (ví dụ: tour đi Đà Nẵng), số người đi hoặc mức giá mong muốn nhé!",
      suggestedTours: [],
      mode: "smart_concierge",
      source: "Delta Travel Guardrail"
    });
  }

  if (matchedTour) {
    const dep = await tourDepartureStatus(db, matchedTour.id);
    const priceFormatted = Number(matchedTour.price).toLocaleString("vi-VN") + " VND";
    const systemPrompt = `Bạn là Trợ lý AI Concierge của Delta Travel. Tư vấn DUY NHẤT tour sau:
- Mã: ${matchedTour.id} | Tên: ${matchedTour.title} | Giá: ${priceFormatted}/khách | Thời lượng: ${matchedTour.duration} | Điểm đón: ${matchedTour.departure} | Phương tiện: ${matchedTour.transport} | Chỗ còn: ${dep.availableSeats} | Mô tả: ${matchedTour.description}
Trình bày gọn gàng bằng gạch đầu dòng (- hoặc •) và **in đậm**. Không dùng bảng Markdown hoặc thẻ <br>. Ngôn ngữ: ${isEn ? "English" : "Tiếng Việt"}.`;

    let answer = "";
    try {
      answer = await queryGroqChat(env, [
        { role: "system", content: systemPrompt },
        ...history.slice(-4).map(h => ({ role: h.role === "user" ? "user" : "assistant", content: String(h.content || "") })),
        { role: "user", content: rawMsg }
      ]);
    } catch {
      answer = `Dưới đây là thông tin về **${matchedTour.title}** (${matchedTour.id}):\n- **Giá trọn gói**: ${priceFormatted}/khách\n- **Thời lượng**: ${matchedTour.duration}\n- **Số chỗ còn lại**: ${dep.availableSeats} chỗ`;
    }
    return jsonResponse({
      answer: answer.replace(/<br\s*\/?>/gi, "\n").trim(),
      suggestedTours: [await publicTour(db, matchedTour)],
      mode: "smart_concierge",
      source: "Delta Travel Live Database"
    });
  }

  let filtered = [...allActiveTours];
  if (criteria.region) filtered = filtered.filter(t => t.region === criteria.region);
  if (criteria.maxBudget) {
    const m = filtered.filter(t => Number(t.price) <= criteria.maxBudget);
    if (m.length > 0) filtered = m;
  }
  if (criteria.minBudget) {
    const m = filtered.filter(t => Number(t.price) >= criteria.minBudget);
    if (m.length > 0) filtered = m;
  }
  const relevant = filtered.slice(0, 3);
  const summary = relevant.map(t => `- [${t.id}] ${t.title} | Giá: ${Number(t.price).toLocaleString("vi-VN")} đ | ${t.duration}`).join("\n");

  let answer = "";
  try {
    answer = await queryGroqChat(env, [
      { role: "system", content: `Bạn là Trợ lý AI Delta Travel. Chỉ tư vấn từ danh sách:\n${summary}\nTrình bày gọn bằng gạch đầu dòng, không dùng bảng hay <br>. Ngôn ngữ: ${isEn ? "English" : "Tiếng Việt"}.` },
      { role: "user", content: rawMsg }
    ]);
  } catch {
    answer = "Dưới đây là các tour phù hợp nhất với nhu cầu của bạn. Bạn có thể bấm vào thẻ tour bên dưới để xem lịch trình hoặc đặt giữ chỗ ngay!";
  }

  const suggestedTours = await Promise.all(relevant.map(t => publicTour(db, t)));
  return jsonResponse({
    answer: answer.replace(/<br\s*\/?>/gi, "\n").trim(),
    suggestedTours,
    mode: "smart_concierge",
    source: "Delta Travel Catalog"
  });
}
