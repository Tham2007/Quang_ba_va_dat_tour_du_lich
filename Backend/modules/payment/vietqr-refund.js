function createVietQrRefundUrl({ bankBin, accountNumber, accountName, amount, reference }) {
  const bin = String(bankBin || "").trim();
  const account = String(accountNumber || "").trim();
  const name = String(accountName || "").trim();
  const value = Number(amount);
  const memo = String(reference || "").trim();

  if (!/^\d{6}$/.test(bin)) throw new Error("Mã BIN ngân hàng phải gồm 6 chữ số.");
  if (!/^[A-Za-z0-9]{4,19}$/.test(account)) throw new Error("Số tài khoản nhận hoàn không hợp lệ.");
  if (!name || name.length > 70) throw new Error("Tên chủ tài khoản nhận hoàn không hợp lệ.");
  if (!Number.isSafeInteger(value) || value <= 0) throw new Error("Số tiền hoàn không hợp lệ.");
  if (!/^REFUND RF[A-F0-9]{16}$/.test(memo)) throw new Error("Mã tham chiếu hoàn tiền không hợp lệ.");

  const query = new URLSearchParams({
    amount: String(value),
    addInfo: memo,
    accountName: name
  });
  return `https://img.vietqr.io/image/${bin}-${account}-compact2.png?${query.toString()}`;
}

module.exports = { createVietQrRefundUrl };
