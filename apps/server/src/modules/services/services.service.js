const { AppError, ErrorCodes } = require('../../core/errors/AppError');
const { isDatabaseMock, getPool, withTransaction, withUserContext } = require('../../core/db/pool');
const audit = require('../../core/audit/audit');
const { canSeePrices } = require('../../../../../packages/shared/roles');
const branchOf = (user) => user?.branchId || 1;
function requireDb(){if(isDatabaseMock())throw new AppError(ErrorCodes.INTERNAL_ERROR,'إدارة الخدمات تحتاج قاعدة بيانات',503)}
const mapService=s=>({id:s.id,code:s.code,nameAr:s.name_ar,nameEn:s.name_en,category:s.category,price:s.price,vatRate:s.vat_rate,specialty:s.specialty,specialtyCode:s.specialty_code||null,visitKind:s.visit_kind,effectiveFrom:s.effective_from,isActive:s.is_active,doctorShareType:s.doctor_share_type||null,doctorShareValue:s.doctor_share_value??null,priceMode:s.price_mode||'fixed',minPrice:s.min_price??null,maxPrice:s.max_price??null});
async function listServices(category,user){
 if(isDatabaseMock())return [];
 const p=[branchOf(user)];let c='';if(category){p.push(category);c='AND category = $2'}
 return withUserContext(user, async (client) => {
  const {rows}=await client.query(`SELECT id,code,name_ar,name_en,category,price,vat_rate,specialty,specialty_code,visit_kind,effective_from,is_active,doctor_share_type,doctor_share_value,price_mode,min_price,max_price FROM services WHERE branch_id=$1 AND is_active=true ${c} ORDER BY category,name_ar`,p);
  const list=rows.map(mapService);
  // Prices are for reception and the accounts side only (see canSeePrices).
  if(canSeePrices(user?.roles))return list;
  return list.map(({price,minPrice,maxPrice,doctorShareType,doctorShareValue,vatRate,...rest})=>rest);
 });
}
/** Next free automatic code (SVC-0001 …), for a service added without one. */
async function nextServiceCode(client,branch){
 await client.query('SELECT pg_advisory_xact_lock($1)',[880000+Number(branch)]);
 const {rows}=await client.query("SELECT COALESCE(MAX(substring(code FROM 5)::bigint),0)+1 AS n FROM services WHERE branch_id=$1 AND code ~ '^SVC-[0-9]{1,15}$'",[branch]);
 return 'SVC-'+String(rows[0].n).padStart(4,'0');
}
async function createService(data,user){
 requireDb();
 return withTransaction(async client=>{
  if(!data.code)data={...data,code:await nextServiceCode(client,branchOf(user))};
  const {rows}=await client.query(`INSERT INTO services(code,name_ar,name_en,category,price,specialty,branch_id,created_by,visit_kind,vat_rate,price_mode) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING *`,[data.code,data.nameAr,data.nameEn||null,data.category,data.price,data.specialty||null,branchOf(user),user.id,data.category==='clinic'?(data.visitKind||'exam'):null,data.vatRate||0,data.priceVariable?'variable':'fixed']);
  const s=rows[0];
  await client.query(`INSERT INTO service_price_history(service_id,branch_id,old_price,new_price,changed_by,reason) VALUES($1,$2,NULL,$3,$4,'إنشاء الخدمة')`,[s.id,branchOf(user),s.price,user.id]);
  await audit.record(client,{user,action:'service.create',entity:'service',entityId:s.id,after:{code:s.code,category:s.category,price:s.price}});
  return mapService(s);
 },user);
}
async function changePrice(id,{price,reason},user){
 requireDb();
 return withTransaction(async client=>{
  const {rows}=await client.query('SELECT * FROM services WHERE id=$1 AND branch_id=$2 AND is_active=true FOR UPDATE',[id,branchOf(user)]);
  const s=rows[0];if(!s)throw new AppError(ErrorCodes.NOT_FOUND,'الخدمة غير موجودة',404);
  if(String(s.price)===String(price))throw new AppError(ErrorCodes.CONFLICT,'السعر الجديد مطابق للسعر الحالي',409);
  const upd=await client.query('UPDATE services SET price=$2 WHERE id=$1 RETURNING *',[id,price]);
  await client.query(`INSERT INTO service_price_history(service_id,branch_id,old_price,new_price,changed_by,reason) VALUES($1,$2,$3,$4,$5,$6)`,[id,branchOf(user),s.price,price,user.id,reason]);
  await audit.record(client,{user,action:'service.price_changed',entity:'service',entityId:id,before:{price:s.price},after:{price,reason}});
  return mapService(upd.rows[0]);
 },user);
}
async function changeVat(id,{vatRate,reason},user){
 requireDb();
 return withTransaction(async client=>{
  const {rows}=await client.query('SELECT * FROM services WHERE id=$1 AND branch_id=$2 AND is_active=true FOR UPDATE',[id,branchOf(user)]);
  const s=rows[0];if(!s)throw new AppError(ErrorCodes.NOT_FOUND,'الخدمة غير موجودة',404);
  if(Number(s.vat_rate)===Number(vatRate))throw new AppError(ErrorCodes.CONFLICT,'النسبة الجديدة مطابقة للنسبة الحالية',409);
  const upd=await client.query('UPDATE services SET vat_rate=$2 WHERE id=$1 RETURNING *',[id,vatRate]);
  await audit.record(client,{user,action:'service.vat_changed',entity:'service',entityId:id,before:{vatRate:s.vat_rate},after:{vatRate,reason}});
  return mapService(upd.rows[0]);
 },user);
}
async function changeDoctorShare(id,{type,value,reason},user){
 requireDb();
 return withTransaction(async client=>{
  const {rows}=await client.query('SELECT * FROM services WHERE id=$1 AND branch_id=$2 AND is_active=true FOR UPDATE',[id,branchOf(user)]);
  const s=rows[0];if(!s)throw new AppError(ErrorCodes.NOT_FOUND,'الخدمة غير موجودة',404);
  if(type&&type!=='none'&&Number(value)>Number(s.price)&&type==='fixed')throw new AppError(ErrorCodes.VALIDATION_ERROR,'نصيب الطبيب الثابت أكبر من سعر الخدمة',400,{fields:['value']});
  const t=!type||type==='none'?null:type;const v=t?String(value):null;
  const upd=await client.query('UPDATE services SET doctor_share_type=$2,doctor_share_value=$3 WHERE id=$1 RETURNING *',[id,t,v]);
  await audit.record(client,{user,action:'service.doctor_share_changed',entity:'service',entityId:id,before:{type:s.doctor_share_type,value:s.doctor_share_value},after:{type:t,value:v,reason}});
  return mapService(upd.rows[0]);
 },user);
}
async function changeOpenPricing(id,{priceMode,minPrice,maxPrice,reason},user){
 requireDb();
 return withTransaction(async client=>{
  const {rows}=await client.query('SELECT * FROM services WHERE id=$1 AND branch_id=$2 AND is_active=true FOR UPDATE',[id,branchOf(user)]);
  const s=rows[0];if(!s)throw new AppError(ErrorCodes.NOT_FOUND,'الخدمة غير موجودة',404);
  const open=priceMode==='open';
  if(open&&(!minPrice||!maxPrice))throw new AppError(ErrorCodes.VALIDATION_ERROR,'حدد الحد الأدنى والأقصى للسعر',400,{fields:['minPrice','maxPrice']});
  if(open&&Number(maxPrice)<Number(minPrice))throw new AppError(ErrorCodes.VALIDATION_ERROR,'الحد الأقصى أقل من الحد الأدنى',400,{fields:['maxPrice']});
  // Variable price: bounds are optional; when set, a price outside them needs a supervisor at reception.
  if(priceMode==='variable'&&minPrice&&maxPrice&&Number(maxPrice)<Number(minPrice))throw new AppError(ErrorCodes.VALIDATION_ERROR,'الحد الأقصى أقل من الحد الأدنى',400,{fields:['maxPrice']});
  const bounded=open||priceMode==='variable';
  const min=bounded?(minPrice||null):null,max=bounded?(maxPrice||null):null;
  const upd=await client.query('UPDATE services SET price_mode=$2,min_price=$3,max_price=$4 WHERE id=$1 RETURNING *',[id,priceMode,min,max]);
  await audit.record(client,{user,action:'service.open_pricing_changed',entity:'service',entityId:id,before:{priceMode:s.price_mode,minPrice:s.min_price,maxPrice:s.max_price},after:{priceMode,minPrice:min,maxPrice:max,reason}});
  return mapService(upd.rows[0]);
 },user);
}
async function getPriceHistory(id,user){
 requireDb();
 const {rows:found}=await getPool().query('SELECT id FROM services WHERE id=$1 AND branch_id=$2',[id,branchOf(user)]);
 if(!found[0])throw new AppError(ErrorCodes.NOT_FOUND,'الخدمة غير موجودة',404);
 const {rows}=await getPool().query('SELECT old_price,new_price,reason,changed_by,created_at FROM service_price_history WHERE service_id=$1 AND branch_id=$2 ORDER BY id DESC',[id,branchOf(user)]);
 return rows;
}
// One general outpatient price per visit kind; a specialty has its own row only when it differs.
const KINDS={exam:['EXAM','كشف'],consultation:['CONS','استشارة']};
const generalCode=kind=>`CLINIC-ALL-${KINDS[kind][0]}`;
async function savePrice(client,{existing,code,name,specialty,kind,price,reason},user){
 let s=existing;
 if(!s)s=(await client.query('SELECT * FROM services WHERE code=$1 AND branch_id=$2 ORDER BY effective_from DESC LIMIT 1 FOR UPDATE',[code,branchOf(user)])).rows[0];
 const old=s?s.price:null;
 if(s&&s.is_active&&Number(old)===Number(price))return mapService(s);
 const {rows}=s
  ?await client.query('UPDATE services SET price=$2,is_active=true WHERE id=$1 RETURNING *',[s.id,price])
  :await client.query(`INSERT INTO services(code,name_ar,category,price,specialty,visit_kind,branch_id,created_by) VALUES($1,$2,'clinic',$3,$4,$5,$6,$7) RETURNING *`,[code,name,price,specialty,kind,branchOf(user),user.id]);
 await client.query('INSERT INTO service_price_history(service_id,branch_id,old_price,new_price,changed_by,reason) VALUES($1,$2,$3,$4,$5,$6)',[rows[0].id,branchOf(user),old,price,user.id,reason]);
 await audit.record(client,{user,action:'service.price_changed',entity:'service',entityId:rows[0].id,before:{price:old},after:{price,reason}});
 return mapService(rows[0]);
}
async function retire(client,ids,reason,user){
 if(!ids.length)return;
 await client.query('UPDATE services SET is_active=false WHERE id=ANY($1::int[])',[ids]);
 for(const id of ids)await audit.record(client,{user,action:'service.use_general_price',entity:'service',entityId:id,after:{reason}});
}
async function setClinicGeneral({exam,consultation,applyToAll,reason},user){
 requireDb();
 return withTransaction(async client=>{
  const saved=[];let removed=0;
  for(const [kind,price] of Object.entries({exam,consultation})){
   if(price===undefined||price===null||price==='')continue;
   saved.push(await savePrice(client,{code:generalCode(kind),name:`${KINDS[kind][1]} عيادات خارجية (السعر العام)`,specialty:null,kind,price,reason},user));
   if(applyToAll){
    const {rows}=await client.query(`SELECT id FROM services WHERE branch_id=$1 AND category='clinic' AND is_active=true AND visit_kind=$2 AND specialty IS NOT NULL AND COALESCE(price_mode,'fixed')='fixed' FOR UPDATE`,[branchOf(user),kind]);
    await retire(client,rows.map(r=>r.id),reason,user);removed+=rows.length;
   }
  }
  if(!saved.length)throw new AppError(ErrorCodes.VALIDATION_ERROR,'أدخل سعر الكشف أو الاستشارة',400);
  return {saved,removed};
 },user);
}
async function setClinicException({specialty,visitKind,price,reason},user){
 requireDb();
 return withTransaction(async client=>{
  const {rows}=await client.query(`SELECT * FROM services WHERE branch_id=$1 AND category='clinic' AND is_active=true AND visit_kind=$2 AND (specialty=$3 OR specialty_code=resolve_specialty_code($3)) ORDER BY id LIMIT 1 FOR UPDATE`,[branchOf(user),visitKind,specialty]);
  const key=require('crypto').createHash('sha1').update(specialty).digest('hex').slice(0,10).toUpperCase();
  return savePrice(client,{existing:rows[0],code:`CLINIC-X-${key}-${KINDS[visitKind][0]}`,name:`${KINDS[visitKind][1]} ${specialty}`,specialty,kind:visitKind,price,reason},user);
 },user);
}
async function useGeneralPrice(id,user){
 requireDb();
 return withTransaction(async client=>{
  const {rows}=await client.query(`SELECT * FROM services WHERE id=$1 AND branch_id=$2 AND category='clinic' AND is_active=true AND specialty IS NOT NULL FOR UPDATE`,[id,branchOf(user)]);
  const s=rows[0];if(!s)throw new AppError(ErrorCodes.NOT_FOUND,'لا يوجد سعر خاص بهذا الرقم',404);
  const general=await client.query('SELECT 1 FROM services WHERE branch_id=$1 AND code=$2 AND is_active=true',[branchOf(user),generalCode(s.visit_kind||'exam')]);
  if(!general.rows[0])throw new AppError(ErrorCodes.CONFLICT,'حدد السعر العام أولاً',409);
  await retire(client,[s.id],'الرجوع للسعر العام',user);
  return {id:s.id};
 },user);
}
/**
 * Raise or lower the prices of a group of services by a percentage: one specialty, one department,
 * or both. `apply: false` only lists what would change. Open-price services (the doctor decides)
 * are left out. Every changed price goes to the price history with the reason.
 */
async function bulkPrice({specialtyCode,category,percent,roundTo=0,reason,apply=false},user){
 requireDb();
 if(!specialtyCode&&!category)throw new AppError(ErrorCodes.VALIDATION_ERROR,'اختر التخصص أو القسم',400,{fields:['specialtyCode','category']});
 const pct=Number(percent);
 if(!Number.isFinite(pct)||pct===0||pct<-90||pct>500)throw new AppError(ErrorCodes.VALIDATION_ERROR,'النسبة بين -90% و500% ولا تساوي صفرًا',400,{fields:['percent']});
 const step=Number(roundTo)||0;
 if(![0,0.5,1,5,10,50,100].includes(step))throw new AppError(ErrorCodes.VALIDATION_ERROR,'التقريب غير صحيح',400,{fields:['roundTo']});
 const run=async client=>{
  const p=[branchOf(user)];const c=[];
  if(specialtyCode){p.push(specialtyCode);c.push('specialty_code=$'+p.length)}
  if(category){p.push(category);c.push('category=$'+p.length)}
  const {rows}=await client.query("SELECT id,code,name_ar,price FROM services WHERE branch_id=$1 AND is_active=true AND COALESCE(price_mode,'fixed')<>'open' AND "+c.join(' AND ')+' ORDER BY name_ar'+(apply?' FOR UPDATE':''),p);
  const changes=[];
  for(const s of rows){
   let next=Number(s.price)*(1+pct/100);
   next=step?Math.round(next/step)*step:Math.round(next*100)/100;
   next=Math.max(0,Math.round(next*100)/100);
   if(next===Number(s.price))continue;
   changes.push({id:s.id,code:s.code,nameAr:s.name_ar,oldPrice:Number(s.price),newPrice:next});
  }
  if(!apply)return {count:changes.length,matched:rows.length,changes};
  const why=reason||('تعديل جماعي '+(pct>0?'+':'')+pct+'%');
  for(const ch of changes){
   await client.query('UPDATE services SET price=$2 WHERE id=$1',[ch.id,ch.newPrice]);
   await client.query('INSERT INTO service_price_history(service_id,branch_id,old_price,new_price,changed_by,reason) VALUES($1,$2,$3,$4,$5,$6)',[ch.id,branchOf(user),ch.oldPrice,ch.newPrice,user.id,why]);
  }
  await audit.record(client,{user,action:'service.bulk_price',entity:'service',entityId:null,after:{specialtyCode:specialtyCode||null,category:category||null,percent:pct,roundTo:step,count:changes.length,reason:why}});
  return {count:changes.length,matched:rows.length,changes};
 };
 return apply?withTransaction(run,user):withUserContext(user,run);
}
module.exports={bulkPrice,setClinicGeneral,setClinicException,useGeneralPrice,listServices,createService,changePrice,changeVat,changeDoctorShare,changeOpenPricing,getPriceHistory};
