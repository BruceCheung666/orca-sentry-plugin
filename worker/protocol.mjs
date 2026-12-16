// Имена хендлеров панель ↔ воркер — одно место правды: tools/build.mjs инлайнит REQUESTS в panel/app.js.
export const REQUESTS = Object.freeze({
  ping: 'ping',
  answerPart: 'answer.part',
});
