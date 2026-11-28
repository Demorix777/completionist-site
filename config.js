/* Настройки сайта. Правь только этот файл, когда подключишь бэкенд. */
window.SITE_CONFIG = {
  /* Адрес Cloudflare Worker с API (вход через Steam, профиль, лидерборд).
     Пусто = сайт работает без входа: только описание, скачивание и пустой лидерборд. */
  apiBase: "",

  /* Откуда брать последний релиз для кнопки «Скачать». */
  releasesRepo: "Demorix777/completionist-releases",
  manifestUrl: "https://raw.githubusercontent.com/Demorix777/completionist-releases/main/latest.json",

  /* Сколько строк лидерборда запрашивать. */
  boardLimit: 100
};
