import postgres from "postgres";
const sql = postgres(process.env.DATABASE_URL, { prepare:false, max:1, idle_timeout:20 });
const zz=(s)=>new Promise(k=>setTimeout(k,s*1000)); let n=0;
for (let i=0;i<54;i++){ [{n}]=await sql`SELECT count(*) FILTER (WHERE status IN ('sent','failed','skipped'))::int n FROM brand_summary_sends WHERE slot_at='2026-12-30 10:37'`; const d=new Date(Date.now()+8*3600e3); if(n>=14 && d.getUTCHours()*60+d.getUTCMinutes()>=641) break; await zz(10); }
await sql`UPDATE brand_summary_reports SET slots='{600,900,1080,1320,0}'`;
for (const x of await sql`SELECT part, status, tries, left(detail,40) d, to_char(done_at AT TIME ZONE 'Asia/Kuala_Lumpur','HH24:MI:SS') siap, substring(body from 'Total Akaun Live: \d+') akaun, substring(body from 'OVERALL REPORTING\*\s+(SPEND: [^\n]+\s+SALES: [^\n]+)') o, substring(body from 'GMV: [^\n]+') gmv, substring(body from 'Data iklan[^\n]+') nota FROM brand_summary_sends ORDER BY done_at`) console.log(JSON.stringify(x));
console.log("kedai:", (await sql`SELECT brand_user_id b, to_char(max(synced_at) AT TIME ZONE 'Asia/Kuala_Lumpur','HH24:MI') s FROM tiktok_shop_daily WHERE stat_date='2026-12-30' GROUP BY 1 ORDER BY 1`).map(x=>x.b+" "+x.s).join(", "));
console.log(JSON.stringify(await sql`SELECT slots,last_error FROM brand_summary_reports`)); await sql.end();
