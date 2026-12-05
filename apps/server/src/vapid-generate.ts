import { generateVapidKeys } from "./vapid.js";

const keys = generateVapidKeys();
console.log("VAPID_PUBLIC_KEY=" + keys.publicKey);
console.log("VAPID_PRIVATE_KEY=" + keys.privateKey);
console.log("VAPID_SUBJECT=https://github.com/Mainkiy1991/Messages");
console.log(
  "Добавьте эти значения в переменные окружения сервера. Приватный ключ никому не пересылайте.",
);
