// Count outcomes missed by the radar, including abstentions and warm-up days.
// Waiting and unavailable outcomes are never treated as moves or as flat days.
export function missedMove(row, side) {
  return (
    row.status === '已结算' && row.actual === side && row.direction !== side
  );
}
export function missedMoves(rows, side) {
  if (side !== '涨' && side !== '跌') throw Error('请指定涨或跌');
  const actual = rows.filter((r) => r.status === '已结算' && r.actual === side);
  const missed = actual.filter((r) => missedMove(r, side));
  const abstained = missed.filter((r) => r.direction === '观望');
  const hit = actual.length - missed.length;
  return {
    actual: actual.length,
    hit,
    misses: missed.length,
    opposite: missed.length - abstained.length,
    abstained: abstained.length,
    insufficient: abstained.filter((r) => r.reason === '样本不足').length,
    recall: actual.length ? hit / actual.length : null,
  };
}
