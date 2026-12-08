export const DAY = 86_400_000;

/** Calendar date (UTC) as YYYY-MM-DD. */
export const ymd = (d: Date) => d.toISOString().slice(0, 10);

/** Local midnight of the given day. */
export const startOfDay = (d = new Date()) => {
  const x = new Date(d);
  x.setHours(0, 0, 0, 0);
  return x;
};
