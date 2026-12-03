/**
 * 給 agent 的共用使用規則（server instructions 與各工具 description 共用，避免多處寫法不一致）。
 */

/** 寫入操作未指定帳本時的判斷規則。 */
export const LEDGER_WRITE_RULE =
  '帳本判斷：使用者沒有說明帳本時，預設用 personal（個人帳）；語意明顯是公司用途（例：公司、客戶、報帳、公務）時用 company；無法判斷且屬於寫入操作時，先向使用者確認再呼叫。';
