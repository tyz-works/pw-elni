// 他団体参戦の印（event.externalEvent）の判定。
// 公式の大会名が【他団体参戦】【他団体】【他団体出場】【海外遠征】【JTO】の角括弧で始まるページは、
// 他団体の興行への参戦・海外遠征で、その団体の本興行ではない（試合は載らない）。
// 純関数。アダプタ（印を付ける）と event-seq（本興行と取り違えない）が使う。
const EXTERNAL_NAME_RE = /^【(?:他団体参戦|他団体出場|他団体|海外遠征|JTO)】/;

export const isExternalName = (name) => typeof name === 'string' && EXTERNAL_NAME_RE.test(name.trim());
