const SQL_TOUR_IMAGES = {
  "korea-seoul-nami.jpg": "luxury-cruise-view.jpg",
  "danang-bana-hoian.jpg": "tour-da-nang.jpg",
  "phuquoc-honthom.jpg": "tour-phu-quoc.jpg",
  "sapa-fansipan.jpg": "tour-sapa.jpg",
  "seoul-autumn.jpg": "hero-bg.png",
  "namsan-tower.jpg": "luxury-cruise-view.jpg",
  "lotte-world.jpg": "hero-bg.png",
  "cau-vang-danang.jpg": "danang.png",
  "hoi-an-den-long.jpg": "tour-hue.jpg",
  "son-tra-linh-ung.jpg": "tour-da-nang.jpg",
  "sunset-town.jpg": "phuquoc.png",
  "cap-treo-hon-thom.jpg": "tour-phu-quoc.jpg",
  "fansipan-peak.jpg": "sapa.png",
  "cat-cat-waterfall.jpg": "tour-sapa.jpg"
};

export async function onRequest(context) {
  const url = new URL(context.request.url);
  const filename = url.pathname.split("/").pop() || "";
  const mapped = SQL_TOUR_IMAGES[filename] || "halong.png";
  const assetUrl = new URL(`/assets/images/${mapped}`, url.origin);
  return context.env.ASSETS.fetch(new Request(assetUrl.toString()));
}
