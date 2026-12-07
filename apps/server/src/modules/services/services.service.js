const { AppError, ErrorCodes } = require('../../core/errors/AppError');
const { isDatabaseMock, getPool, withTransaction, withUserContext } = require('../../core/db/pool');
const audit = require('../../core/audit/audit');
const branchOf = (user) => user?.branchId || 1;
function requireDb(){if(isDatabaseMock())throw new AppError(ErrorCodes.INTERNAL_ERROR,'إدارة الخدمات تحتاج قاعدة بيانات',503)}
const mapService=s=>({id:s.id,code:s.code,nameAr:s.name_ar,nameEn:s.name_en,category:s.category,price:s.price,vatRate:s.vat_rate,specialty:s.specialty,specialtyCode:s.specialty_code||null,visitKind:s.visit_kind,effectiveFrom:s.effective_from,isActive:s.is_active,doctorShareType:s.doctor_share_type||null,doctorShareValue:s.doctor_share_value??null,priceMode:s.price_mode||'fixed',minPrice:s.min_price??null,maxPrice:s.max_price??null});
async function listServices(category,user){
 if(isDatabaseMock())return [];
 const p=[branchOf(user)];let c='';if(category){p.push(category);c='AND category = $2'}
 return withUserContext(user, async (client) => {
  const {rows}=await client.query(`SELECT id,code,name_ar,name_en,category,price,vat_rate,specialty,specialty_code,visit_kind,effective_from,is_active,doctor_share_type,doctor_share_value,price_mode,min_price,max_price FROM services WHERE branch_id=$1 AND is_active=true ${c} ORDER BY category,name_ar`,p);
  return rows.map(mapService);
 });
}
async function createService(data,user){
 requireDb();
 return withTransaction(async client=>{
  const {rows}=await client.query(`INSERT INTO services(code,name_ar,name_en,category,price,specialty,branch_id,created_by,visit_kind,vat_rate) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING *`,[data.code,data.nameAr,data.nameEn||null,data.category,data.price,data.specialty||null,branchOf(user),user.id,data.category==='clinic'?(data.visitKind||'exam'):null,data.vatRate||0]);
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
  const min=open?minPrice:null,max=open?maxPrice:null;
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
module.exports={listServices,createService,changePrice,changeVat,changeDoctorShare,changeOpenPricing,getPriceHistory};
