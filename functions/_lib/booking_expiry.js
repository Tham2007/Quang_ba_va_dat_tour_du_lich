function changes(result) {
  return Number(result?.meta?.changes || 0);
}

export async function releaseBookingInventory(db, booking) {
  const now = new Date().toISOString();
  await db.batch([
    db.prepare(`
      UPDATE schedules
      SET reserved_seats = MAX(0, reserved_seats - ?)
      WHERE id = ? AND EXISTS (
        SELECT 1 FROM bookings
        WHERE id = ? AND seats_released = 0 AND status IN ('CANCELLED', 'REFUND_PENDING')
      )
    `).bind(booking.seats_held, booking.schedule_id, booking.id),
    db.prepare(`
      UPDATE vouchers
      SET used_count = MAX(0, used_count - (
        SELECT COUNT(*) FROM voucher_redemptions
        WHERE booking_id = ? AND status = 'ACTIVE'
      )), updated_at = ?
      WHERE id = (
        SELECT voucher_id FROM voucher_redemptions
        WHERE booking_id = ? AND status = 'ACTIVE' LIMIT 1
      ) AND EXISTS (
        SELECT 1 FROM bookings WHERE id = ? AND seats_released = 0 AND status IN ('CANCELLED', 'REFUND_PENDING')
      )
    `).bind(booking.id, now, booking.id, booking.id),
    db.prepare(`
      UPDATE voucher_redemptions SET status = 'RELEASED'
      WHERE booking_id = ? AND status = 'ACTIVE' AND EXISTS (
        SELECT 1 FROM bookings WHERE id = ? AND seats_released = 0 AND status IN ('CANCELLED', 'REFUND_PENDING')
      )
    `).bind(booking.id, booking.id),
    db.prepare(`
      UPDATE bookings SET seats_released = 1, updated_at = ?
      WHERE id = ? AND seats_released = 0 AND status IN ('CANCELLED', 'REFUND_PENDING')
    `).bind(now, booking.id)
  ]);
}

export async function expireUnpaidBookings(db) {
  if (!db) throw new Error("Cloudflare D1 binding (DB) is required for booking expiry.");

  const now = new Date().toISOString();
  const due = await db.prepare(`
    SELECT id FROM bookings
    WHERE status = 'PENDING_PAYMENT' AND expires_at <= ?
    ORDER BY expires_at ASC
    LIMIT 100
  `).bind(now).all();

  let expiredCount = 0;
  for (const { id } of due.results || []) {
    const updatedAt = new Date().toISOString();
    const result = await db.prepare(`
      UPDATE bookings
      SET status = 'CANCELLED', cancellation_reason = 'PAYMENT_EXPIRED', updated_at = ?
      WHERE id = ? AND status = 'PENDING_PAYMENT' AND expires_at <= ?
    `).bind(updatedAt, id, now).run();
    expiredCount += changes(result);
  }

  const unreleased = await db.prepare(`
    SELECT id, schedule_id, seats_held FROM bookings
    WHERE status IN ('CANCELLED', 'REFUND_PENDING')
      AND seats_released = 0
    ORDER BY updated_at ASC
    LIMIT 100
  `).all();
  for (const booking of unreleased.results || []) {
    await releaseBookingInventory(db, booking);
  }

  return expiredCount;
}
