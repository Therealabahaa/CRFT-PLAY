'use strict';
const mt=(en,ar)=>document.documentElement.lang==='ar'?ar:en;
const marketSummary=()=>pos.cart.map(l=>l.name+' × '+l.qty).join(', ');
function marketLog(action,detail) {
  api('/api/market-event','POST',{action,detail}).catch(e=>toast(e.message,'err'));
}
function refreshMarketPrices() {
  if(pos.channel!=='store'||pos.edit||pos.phone)return;
  let changed=false;
  for(const l of pos.cart){
    const it=state.menu?.items.find(i=>i.id===l.item_id);
    if(!it)continue;
    const price=lineUnit(it,l.options,l.size,l.grams,l.staff);
    if(l.unit!==price){ l.unit=price;changed=true; }
  }
  if(changed)drawCart();else drawSum();
}
function basketSavings() {
  const totals=new Map();
  for(const l of pos.cart) if(!l.size&&!l.grams&&!l.staff) totals.set(l.item_id,(totals.get(l.item_id)||0)+l.qty);
  let result=0;
  for(const [id,qty] of totals) {
    const it=state.menu?.items.find(i=>i.id===id);
    if(it?.market_rule) result+=marketSaving(it.market_rule,qty,it.price,today());
  }
  return roundMoney(result);
}
// A selection always points back to its original product, even when the labels are identical.
function marketScan(code,items,grams=0) {
  const choices=[];
  for(const item of items) {
    const picks=item.options.filter(o=>o.pick);
    if((item.by_weight&&!grams)||(picks.length>1&&picks.some(o=>o.multi))) {
      choices.push({item,custom:true,name:item.name,price:tilePrice(item)});continue;
    }
    for(const size of item.sizes?.length?item.sizes.map(z=>z.name):[''])
      for(const opts of picks.length?picks.map(o=>[o.name]):[[]])
        choices.push({item,size,opts,grams,name:[item.name,size,...opts].filter(Boolean).join(' · '),price:money(lineUnit(item,opts,size,grams))});
  }
  const add=c=>addToCart(c.item,c);
  if(choices.length===1) return add(choices[0]);
  const m=modal({title:tr('Choose an item'),body:`<p class="muted" dir="ltr">${esc(code)}</p>${choices.map((c,i)=>`<button type="button" class="btn mk-choice" data-match="${i}"><span>${esc(c.name)}<small>${c.item.barcode_untracked?tr('Stock not set up'):c.item.barcode_stock==null?'':tr('In stock')+' · '+c.item.barcode_stock}</small></span><b>${c.price}</b></button>`).join('')}`});
  $$('[data-match]',m.el).forEach((b,i)=>b.onclick=()=>{m.close();add(choices[i]);});
}
function scaleScan(code) {
  const prefix=state.settings.scale_prefix;
  if(!prefix||!code.startsWith(prefix)||!/^\d{13}$/.test(code)) return false;
  const items=barcodeMatches(state.menu.items,code.slice(2,7)).filter(i=>i.active&&i.by_weight);
  const grams=Number(code.slice(7,12));
  if(!items.length||!grams||[...code].reduce((n,c,i)=>n+Number(c)*(i%2?3:1),0)%10)
    toast(mt('Check the scale code and weight.','راجع كود الميزان والوزن.'),'err');
  else marketScan(code,items,grams);
  return true;
}
function marketTill(shift) {
  const top=$('#pos-q').parentElement;
  top.classList.add('mk-search');
  $('#pos-q').title=mt('F2 Search · F8 Charge','F2 بحث · F8 تحصيل');
  $('#pos-find').textContent=mt('Sales','المبيعات');
  if($('#pos-drawer')) $('#pos-drawer').textContent=mt('Drawer','الدرج');
  top.insertAdjacentHTML('afterend',`<div class="mk-tools" id="mk-tools">
    <button class="btn" id="mk-price">${mt('Price check','استعلام سعر')} · F3</button>
    <button class="btn" id="mk-hold">${mt('Hold','تعليق')} · F4</button>
    <button class="btn" id="mk-resume"></button><button class="btn" id="mk-receipt" hidden>${mt("Last receipt","آخر إيصال")}</button>
    ${hasPerm('inventory')&&planOk('pro')?`<button class="btn" id="mk-receive">${mt('Restock','توريد')}</button><button class="btn" id="mk-lots" hidden></button>`:''}
    </div>`);
  const bar=$('#mk-tools');
  bar.dataset.key='crft-baskets-'+state.user.id+'-'+shift.id;
  $('#mk-price').onclick=()=>marketLookup(mt('Price check','استعلام سعر'),it=>{
    const prices=it.sizes?.length?it.sizes.map(s=>[s.name,money(s.price)]):[[it.name,tilePrice(it)],...(it.staff_price!=null&&able('staff_sale')?[[tr('Staff price'),money(it.staff_price)]]:[])];
    modal({title:it.name,body:marketTable(prices)+ruleInfo(it)});
  });
  $('#mk-hold').onclick=safe(()=>{
    if(!pos.cart.length)return;
    const list=heldList();
    list.push({cart:pos.cart,note:pos.note,dtype:pos.dtype,dval:pos.dval,at:new Date().toLocaleTimeString()});
    sessionStorage.setItem(bar.dataset.key,JSON.stringify(list));
    marketLog('hold',marketSummary());posReset();drawCart();marketFocus();setTimeout(()=>{if($('#mk-tools'))marketButtons();},0);
  });
  $('#mk-resume').onclick=()=>{
    const list=heldList();
    const m=modal({title:mt('Held baskets','السلات المعلقة'),body:list.map((d,i)=>`<button class="btn mk-choice" data-resume="${i}"><span>${esc(d.cart.map(l=>l.name+' × '+l.qty).join(', '))}</span><small>${esc(d.at)}</small></button>`).join('')});
    $$('[data-resume]',m.el).forEach((b,i)=>b.onclick=safe(async()=>{
      b.disabled=true;
      try {
        const menu=await loadMenu(true),d=list[i];
        const cart=d.cart.map(l=>{
          const it=menu.items.find(x=>x.id===l.item_id&&x.active);
          if(!it||!!it.by_weight!==!!l.grams||(l.size?!sizeOf(it,l.size):it.sizes.length)||l.options.some(o=>!it.options.some(a=>a.name===o))) throw Error(mt('A product changed. Check Products.','منتج اتغير، راجع المنتجات.'));
          return cartLine(it,l.options,l.note,l.qty,l.size,l.grams,!!l.staff);
        });
        if(!m.el.isConnected||pos.cart.length)return;
        list.splice(i,1);sessionStorage.setItem(bar.dataset.key,JSON.stringify(list));
        Object.assign(pos,{cart,note:d.note,dtype:d.dtype,dval:d.dval});marketLog('resume',marketSummary());
        m.close();drawCart();marketFocus();
      } finally {b.disabled=false;}
    }));
  };
  if($('#mk-receive')) {
    $('#mk-receive').onclick=()=>marketLookup(mt('Restock','توريد'),restockProduct);
    expiryBadge();
  }
}
function heldList(){return JSON.parse(sessionStorage.getItem($('#mk-tools').dataset.key)||'[]');}
function marketFocus(){pos.q='';const q=$('#pos-q');if(q){q.value='';drawItems();if(!TOUCH())q.focus();}}
function marketButtons(){
  if(!$('#mk-tools'))return;
  const n=heldList().length,busy=pos.channel!=='store'||pos.edit||pos.phone||pos.table;
  $('#mk-hold').disabled=!!busy||!pos.cart.length;
  $('#mk-resume').textContent=mt('Resume','استئناف')+' ('+n+')';
  $('#mk-resume').disabled=!!busy||!!pos.cart.length||!n;
}
document.addEventListener('keydown',e=>{
  if(!$('#mk-tools')||$('.overlay')||e.repeat||e.altKey||e.ctrlKey||e.metaKey)return;
  const id={F2:'#pos-q',F3:'#mk-price',F4:'#mk-hold',F8:'#c-pay'}[e.key];
  if(id){e.preventDefault();if(e.key==='F2')$(id).select();else $(id)?.click();}
});
function marketTable(rows) {
  return rows.length?`<div class="tbl-wrap"><table><tbody>${rows.map(r=>`<tr>${r.map(c=>`<td>${esc(String(c??'—'))}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`:`<p class="muted">${mt('No entries','لا توجد بيانات')}</p>`;
}
function marketLookup(title,choose,scope=()=>true){
  const m=modal({title,body:`<input id="mk-search" autocomplete="off" placeholder="${tr('🔍 Scan a barcode or search…')}"><div id="mk-results"></div>`});
  const box=$('#mk-search',m.el),results=$('#mk-results',m.el);
  const pick=it=>{m.close();safe(choose)(it);};
  const draw=enter=>{
    const q=box.value.trim().toLowerCase();
    const all=state.menu.items.filter(i=>i.active&&scope(i)),exact=barcodeMatches(all,q);
    const list=exact.length?exact:all.filter(i=>!q||i.name.toLowerCase().includes(q)).slice(0,40);
    if(enter&&q&&list.length===1)return pick(list[0]);
    results.innerHTML=list.map(i=>`<button class="btn mk-choice"><span>${esc(i.name)}<small dir="ltr">${esc([i.barcode,...(i.more_barcodes||[])].filter(Boolean).join(' · '))}</small>${i.barcode_stock==null?'':`<small>${tr('In stock')} · ${i.barcode_stock}</small>`}</span><b>${money(i.price)}</b></button>`).join('')||tr('Nothing here');
    $$('button',results).forEach((b,i)=>b.onclick=()=>pick(list[i]));
  };
  box.oninput=()=>draw(false);box.onkeydown=e=>{if(e.key==='Enter'){e.preventDefault();draw(true);}};draw(false);
}

const mkInput=(label,name,type='text',value='',attrs='')=>`<label class="field">${label}<input name="${name}" type="${type}" value="${esc(value)}" ${attrs}></label>`;
function marketForm(title,body,action,submit) {
  const m=modal({title,body:`<form class="mk-form">${body}<button class="btn primary block" type="submit">${action}</button></form>`});
  const form=$('form',m.el),button=$('button[type=submit]',form);
  form.onsubmit=safe(async e=>{
    e.preventDefault();if(button.disabled)return;button.disabled=true;
    try{await submit(Object.fromEntries(new FormData(form)),m);}finally{button.disabled=false;}
  });
  return m;
}
async function restockProduct(it) {
  const g=(await api('/api/ingredients')).find(g=>g.product_id===it.id&&g.stocked);
  if(!g||it.inventory_mode!=='simple')throw Error(tr('Barcode items need tracked stock before sale.'));
  const unit=it.by_weight?'kg':tr('Piece');
  const m=marketForm(it.name,`<p class="muted"><span dir="ltr">${esc(it.barcode||'')}</span> · ${tr('In stock')} · ${g.stock} ${esc(g.unit)}</p>
    <div class="grid2">${mkInput(mt('Quantity received','الكمية الواردة'),'qty','number','',it.by_weight?'step=".001" min=".001" required':'min="1" required')}
    ${it.by_weight?'<b>kg</b>':mkInput(tr('Pieces per pack'),'size','number',g.purchase_size||1,'required min="1" max="10000"')}</div>
    <div class="grid2">${mkInput(mt('Total purchase cost','إجمالي تكلفة الشراء'),'cost','number','','required min="0" step="'+moneyStep()+'"')}
    ${mkInput(tr('Expiry date (optional)'),'expiry','date')}</div>
    <p id="mk-preview"></p>
    <label class="field">${mt('Paid from','الدفع من')}<select name="method">${[['cash',mt('Outside drawer','خارج الدرج')],['drawer',mt('Cash drawer','درج الكاشير')],['bank',mt('Bank','البنك')],['credit',mt('Supplier credit','آجل للمورد')]].map(([v,t])=>`<option value="${v}">${t}</option>`).join('')}</select></label>
    ${mkInput(mt('Supplier','المورد'),'supplier')}`,mt('Receive stock','استلام المخزون'),async(d,m)=>{
      const size=it.by_weight?1000:+d.size;
      await api('/api/purchases','POST',{pay_method:d.method,on_account:d.method==='credit',supplier:d.supplier,lines:[
        {ingredient_id:g.id,expected_product:it.id,purchase_unit:!it.by_weight&&size>1?tr('Carton'):unit,purchase_qty:+d.qty,size,total_cost:+d.cost,expiry:d.expiry}]});
      m.close();toast(tr('Saved'));await loadMenu(true);
      if($('#mk-tools')){marketFocus();expiryBadge();}
      if($('#inv'))await views.inventory.refresh(true);
    });
  const form=$('form',m.el);
  form.oninput=()=>{
    const qty=+val(form,'qty')*(it.by_weight?1000:+val(form,'size'));
    $('#mk-preview',form).textContent=qty?mt('New balance','الرصيد الجديد')+' · '+(Math.round((g.stock+qty)*10000)/10000)+' '+g.unit:'';
  };
  $('input[name=qty]',form).onkeydown=e=>{if(e.key==='Enter'){e.preventDefault();$('input[name=cost]',form).focus();}};
}
async function expiryBadge(){
  const b=$('#mk-lots');if(!b)return;
  try{
    const lots=await api('/api/inventory/expiry'),n=lots.filter(l=>l.days<=7).length;
    b.hidden=!n;b.textContent=mt('Expiry alerts','تنبيهات الصلاحية')+' · '+n;
    b.onclick=safe(showLots);
  }catch(e){toast(e.message,'err');}
}
async function showLots(){
  const lots=await api('/api/inventory/expiry');
  modal({wide:true,title:mt('Expiry by batch','الصلاحية حسب الدفعة'),body:`<p>${mt('Dated stock is used in expiry order. Check the shelf before selling.','يُخصم من الأقرب انتهاءً أولاً. راجع الرف قبل البيع.')}</p>`+
    marketTable(lots.map(l=>[l.name,'#'+l.id,l.remaining+' '+l.unit,l.expires,l.days<0?mt('Expired','منتهي'):l.days===0?mt('Today','اليوم'):l.days+' '+mt('days','يوم')]))});
}
async function marketCount(){
  const [menu,stock]=await Promise.all([loadMenu(true),api('/api/ingredients')]);
  const counted=new Map();
  const m=modal({wide:true,title:mt('Scan to count','جرد بالباركود'),body:`<input id="mc-code" autocomplete="off" placeholder="${mt('Scan each piece or enter a barcode','امسح كل قطعة أو اكتب الباركود')}"><p>${mt('Only the products below will change. Enter counts in pieces or grams.','الجرد هيغير المنتجات اللي تحت بس. اكتب العدد بالقطعة أو بالجرام.')}</p>
    <div id="mc-lines"></div>`,footer:`<button class="btn" data-close>${tr('Cancel')}</button><button class="btn primary" id="mc-save" disabled>${mt('Apply count','اعتماد الجرد')}</button>`});
  const input=$('#mc-code',m.el),lines=$('#mc-lines',m.el),save=$('#mc-save',m.el);
  function draw(){
    lines.innerHTML=Array.from(counted.values(),r=>`<div class="mk-choice"><span>${esc(r.g.name)} · ${r.g.stock} ${esc(r.g.unit)}</span><input aria-label="${tr('Stock')}" type="number" min="0" value="${r.qty}" style="width:100px" data-id="${r.g.id}"><b>${r.qty-r.g.stock}</b><button class="btn" data-delete="${r.g.id}">×</button></div>`).join('');
    save.disabled=!counted.size;
  }
  lines.oninput=e=>{const r=counted.get(+e.target.dataset.id);r.qty=e.target.valueAsNumber;e.target.nextElementSibling.textContent=Number.isFinite(r.qty)?r.qty-r.g.stock:'—';};
  lines.onclick=e=>{if(e.target.dataset.delete){counted.delete(+e.target.dataset.delete);draw();}};
  const add=it=>{
    const g=stock.find(g=>g.product_id===it.id&&g.stocked);
    if(!g||it.inventory_mode!=='simple')return toast(tr('Stock not set up'),'err');
    counted.set(g.id,{g,qty:(counted.get(g.id)?.qty||0)+(it.by_weight?0:1)});draw();
    if(it.by_weight)$('[data-id="'+g.id+'"]',lines).select();else input.focus();
  };
  input.onkeydown=e=>{
    if(e.key!=='Enter')return;
    e.preventDefault();const code=input.value.trim();input.value='';
    const matches=barcodeMatches(menu.items,code).filter(i=>i.active);
    if(!matches.length)return toast(tr('Nothing here'),'err');
    if(matches.length===1)add(matches[0]);else chooseBarcodeItem(code,matches,add);
  };
  save.onclick=safe(async()=>{
    const rows=Array.from(counted.values());
    if(rows.some(r=>!Number.isInteger(r.qty)||r.qty<0))throw Error(mt('Check the counts','راجع الكميات'));
    save.disabled=true;
    try{
      await api('/api/inventory/count','POST',{category:'counting',lines:rows.map(r=>({ingredient_id:r.g.id,counted:r.qty,expected:r.g.stock}))});
      m.close();toast(tr('Saved'));await views.inventory.refresh(true);
    }finally{save.disabled=false;}
  });
}
function marketInventory(el) {
  const row=document.createElement('div');row.className='mk-tools';
  $('.page-head',el).after(row);
  for(const [title,fn] of [[mt('Quick restock','توريد سريع'),async()=>{await loadMenu(true);marketLookup(mt('Restock','توريد'),restockProduct);}],
    [mt('Scan to count','جرد بالباركود'),marketCount],[mt('Expiry dates','تواريخ الصلاحية'),showLots],
    [mt('Supplier accounts','حسابات الموردين'),()=>{inv.tab='bills';return views.inventory.refresh(true);}]]) {
    const b=document.createElement('button');b.className='btn';b.textContent=title;b.onclick=safe(fn);row.appendChild(b);
  }
}

function ruleInfo(it) {
  const r=it.market_rule;
  if(!r)return '';
  return `<p>${r.min?mt('Wholesale','جملة')+' × '+r.min+' · '+money(r.wholesale):''}</p>
    <p>${r.kind==='free'?mt('Buy','اشتري')+' '+r.group+' + 1':r.kind==='percent'?'-'+r.value+'%':r.kind==='bundle'?r.group+' × '+esc(it.name)+' = '+money(r.value):''} ${esc(r.from)} — ${esc(r.until)}</p>`;
}
function offerEditor(it) {
  const r=it.market_rule||{};
  const m=marketForm(it.name,`<h3>${mt('Wholesale pricing','سعر الجملة')}</h3>
    <p>${mt('Retail','قطاعي')} · ${money(it.price)}</p>
    <div class="grid2">${mkInput(mt('Minimum quantity','أقل كمية'),'min','number',r.min||'','min="1" max="99"')}
    ${mkInput(mt('Price per piece','سعر القطعة'),'wholesale','number',r.wholesale||'','step="'+moneyStep()+'" min="0"')}</div>
    <h3>${mt('Promotion','عرض')}</h3><label class="field">${mt('Best price applies automatically. Offers do not stack.','يتم تطبيق أفضل سعر تلقائياً بدون جمع العروض.')}
    <select name="kind">${[['',mt('None','بدون')],['percent',mt('Percentage off','خصم نسبة')],['free',mt('Buy N, get one free','اشتري كمية وخد واحدة مجاناً')],['bundle',mt('Group price','سعر المجموعة')]].map(([k,t])=>`<option value="${k}" ${k===r.kind?'selected':''}>${t}</option>`).join('')}</select></label>
    <div class="grid2">${mkInput(mt('Quantity','الكمية'),'group','number',r.group||'','min="1" max="99"')}
    ${mkInput(mt('Discount % or group price','نسبة الخصم أو سعر المجموعة'),'value','number',r.value||'','step="any" min="0"')}</div>
    <div class="grid2">${mkInput(mt('Start','من'),'from','date',r.from||'')}${mkInput(mt('End','حتى'),'until','date',r.until||'')}</div>`,tr('Save'),async(d,m)=>{
      await api('/api/items/'+it.id+'/market-rule','PUT',d);await loadMenu(true);m.close();await views.menu.refresh();toast(tr('Saved'));
    });
  const kind=$('[name=kind]',m.el);
  kind.onchange=()=>{for(const [k,show] of [['group',['free','bundle'].includes(kind.value)],['value',['percent','bundle'].includes(kind.value)]]) {
    const field=$('[name='+k+']',m.el);field.disabled=!show;field.required=show;field.parentElement.hidden=!show;
  }};kind.onchange();
}
function marketImport(){
  const headers=['Barcode','Name','Price','Cost','Stock','Expiry'];
  const m=marketForm(mt('New products from Excel','منتجات جديدة من إكسل'),`<p>${mt('Add new products only. Keep barcodes as text. Optional expiry uses YYYY-MM-DD.','للمنتجات الجديدة فقط. احفظ الباركود كنص وتاريخ الصلاحية الاختياري بصيغة YYYY-MM-DD.')}</p>
    <button class="btn" type="button" id="mk-template">${mt('Download template','تحميل النموذج')}</button>
    <input type="file" accept=".csv,.xlsx" required><div id="mk-preview"></div>`,tr('Import'),async(d,m)=>{
      if(!file)return;
      await api('/api/items/import','POST',{products:true,file,apply:true});m.close();await views.menu.refresh();toast(tr('Saved'));
    });
  let file='';
  $('#mk-template',m.el).onclick=()=>downloadBlob(xlsxBlob(headers,[]),'products.xlsx');
  const input=$('input',m.el),go=$('button[type=submit]',m.el);go.disabled=true;
  input.onchange=safe(async()=>{
    const f=input.files[0];go.disabled=true;file='';$('#mk-preview',m.el).innerHTML='';
    if(!f)return;
    if(f.size>700000)throw Error(tr('That file is too big — keep only the menu sheet (under 700 KB)'));
    const b64=await new Promise((resolve,reject)=>{const r=new FileReader();r.onload=()=>resolve(r.result.split(',')[1]);r.onerror=reject;r.readAsDataURL(f);});
    const data=await api('/api/items/import','POST',{file:b64,products:true});
    if(f!==input.files[0])return;
    $('#mk-preview',m.el).innerHTML='<p>'+tr('Products')+' · '+data.count+'</p>'+marketTable([headers,...data.preview.map(p=>[p.barcode,p.name,p.price,p.unit_cost,p.opening_qty,p.expiry])]);
    file=b64;go.disabled=false;
  });
}
// Code 39 bars, with a narrow inter-character gap and blank quiet zones.
function labelBars(code){
  const alphabet='0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ-*';
  const masks=[0x034,0x121,0x061,0x160,0x031,0x130,0x070,0x025,0x124,0x064,0x109,0x049,0x148,0x019,0x118,0x058,0x00d,0x10c,0x04c,0x01c,0x103,0x043,0x142,0x013,0x112,0x052,0x007,0x106,0x046,0x016,0x181,0x0c1,0x1c0,0x091,0x190,0x0d0,0x085,0x094];
  let x=12,bars='';
  for(const c of '*'+code.toUpperCase()+'*'){
    const mask=masks[alphabet.indexOf(c)];
    for(let n=8;n>=0;n--){const w=(mask>>n)&1?2:1;if(!(n%2))bars+=`<rect x="${x}" width="${w}" height="50"/>`;x+=w;}
    x++;
  }
  return `<svg viewBox="0 0 ${x+12} 50" width="${(x+12)*0.24}mm" height="12mm" xmlns="http://www.w3.org/2000/svg">${bars}</svg>`;
}
function marketLabels(it){
  const code=it.barcode||('9'+String(it.id).padStart(8,'0'));
  marketForm(it.name,`<p>${esc(code)} · ${money(it.price)}</p>
    ${it.barcode?'':mt('This will save a new barcode on the product.','سيتم حفظ باركود جديد للمنتج.')}
    ${mkInput(mt('Labels','عدد الملصقات'),'qty','number',1,'min="1" max="200" required')}`,mt('Create A4 PDF','إنشاء ملف PDF مقاس A4'),async(d,m)=>{
    if(code.length>23)throw Error(mt('This code is too long for the label.','الباركود أطول من مساحة الملصق.'));
    if(!it.barcode){
      if(barcodeMatches(state.menu.items,code).length)throw Error(mt('Code in use. Assign another barcode.','الكود مستخدم. اختار باركود آخر.'));
      await api('/api/items/'+it.id,'PUT',{barcode:code});await views.menu.refresh();
    }
    const label=`<div style="break-inside:avoid;text-align:center;border:1px dashed #aaa;padding:3mm;line-height:1.2"><b>${esc(it.name)} · ${money(it.price)}</b><br>${labelBars(code)}<br>${esc(code.toUpperCase())}</div>`;
    await printA4(`<div dir="ltr" style="display:grid;grid-template-columns:1fr 1fr">${label.repeat(+d.qty)}</div>`,'barcode-labels');m.close();
  });
}
function marketProductTools(){
  const row=$('.mn-tool');
  for(const [id,title,fn,filter] of [
    ['mk-offer',mt('Pricing & offers','الأسعار والعروض'),offerEditor,i=>!i.by_weight&&!i.sizes.length],
    ['mk-labels',mt('Barcode labels','ملصقات الباركود'),marketLabels,i=>i.inventory_mode==='simple']
  ]){
    const b=document.createElement('button');b.className='btn';b.id=id;b.textContent=title;
    b.onclick=safe(async()=>{await loadMenu(true);marketLookup(title,fn,filter);});row.appendChild(b);
  }
}
async function marketReport(){
  const r=await api('/api/reports/market?from='+rep.from+'&to='+rep.to);
  const table=(title,rows)=>`<details><summary>${title} · ${rows.length}</summary>${marketTable(rows)}</details>`;
  const stock=(title,fn)=>table(title,r.stock.filter(fn).map(i=>[i.name,i.stock+' '+i.unit,i.last_sale]));
  const actions={refund:mt('Refund','مرتجع'),void:mt('Void','إلغاء'),hold:mt('Hold','تعليق'),resume:mt('Resume','استئناف'),price:mt('Price change','تعديل السعر'),remove:mt('Removed','حذف'),clear:mt('Cleared','تفريغ'),pricing:mt('Offer','عرض'),edit:mt('Edit','تعديل')};
  modal({title:mt('Supermarket report','تقرير السوبر ماركت'),wide:true,body:`<div class="mk-report">
    <h3>${mt('Current packaged stock','رصيد المنتجات الحالي')}</h3>
    <p>${mt('Cost value','قيمة التكلفة')} <b>${money(r.value)}</b> · ${mt('Potential gross profit at list price','الربح المتوقع بسعر البيع')} <b>${money(r.potential)}</b></p>
    ${table(mt('Expired or due within 7 days','منتهي أو ينتهي خلال ٧ أيام'),r.lots.map(l=>[l.name,l.remaining+' '+l.unit,l.expires]))}
    ${stock(mt('Negative stock','رصيد سالب'),i=>i.stock<0)}
    ${stock(mt('At or below minimum','وصل للحد الأدنى'),i=>i.stock<=i.min_stock)}
    ${stock(mt('No sales in 30 days','بدون مبيعات آخر ٣٠ يوم'),i=>!i.last_sale||i.last_sale<r.cutoff)}
    ${table(mt('Unpaid suppliers','مستحقات الموردين'),r.suppliers.map(s=>[s.supplier,money(s.owed)]))}
    <h3>${rep.from} — ${rep.to} · ${mt('All payment methods','كل طرق الدفع')}</h3>
    ${table(mt('Top 20 by estimated product profit','أعلى ٢٠ حسب الربح التقديري'),r.profit.map(p=>[p.name,money(p.margin)]))}
    ${table(mt('Review · 3+ of the same action per cashier','للمراجعة · تكرار نفس الحركة ٣ مرات أو أكثر لكل كاشير'),r.review.map(e=>[e.name,actions[e.action],e.n]))}
    ${table(mt('Latest 250 till events','آخر ٢٥٠ حركة كاشير'),r.events.map(e=>[e.stamp,e.name,actions[e.action]||e.action,e.detail]))}
    </div>`});
}
