import pg from "pg";
import fs from "node:fs/promises";
import path from "node:path";
const pool=new pg.Pool({connectionString:process.env.DATABASE_URL,ssl:{rejectUnauthorized:false},max:1});
const tables=["competitions","teams","matches","team_match_stats","standings","team_season_stats","shots"];
try{
 const dir=path.join(process.cwd(),"public","data");await fs.mkdir(dir,{recursive:true});
 for(const table of tables){
  const result=await pool.query("SELECT row_data FROM "+table+" ORDER BY id");
  const rows=result.rows.map(r=>r.row_data);
  await fs.writeFile(path.join(dir,table+".json"),JSON.stringify({rows,total:rows.length}));
  console.log(table+": "+rows.length+" exported");
 }
}finally{await pool.end()}
