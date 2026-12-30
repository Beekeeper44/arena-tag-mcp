import base64
from playwright.sync_api import sync_playwright
img="data:image/png;base64,"+base64.b64encode(open("" + __import__("os").path.join(__import__("os").path.dirname(__file__), "burrow.png") + "","rb").read()).decode()
def card(i,name,ev,conf_case):
    return dict(item_id=f"00000000-0000-4000-8000-{i:012d}",player_name=name,set_name="2020 Panini Contenders Optic",sport="football",grade="psa 9",grading_company="psa",
      ev=ev,ev_date="2026-10-22",ev_source="approved",ev_age_days=8,last_comp=95,tag="sd_yahoo_pack",status="hidden",set_number="81",cert="64893337",ac="4225660",bin="11711",slot="25",po_number="4416",purchase_cost=98,times_sold_back=6,img=img)
cards=[card(1,"Joe Burrow",99,"red"),card(2,"Ja'Marr Chase",80,"ok")]
res=[]
def check(n,g,e): ok=g==e; res.append(ok); print("PASS" if ok else "FAIL",n,"" if ok else (g,e))
with sync_playwright() as p:
  b=p.chromium.launch(); pg=b.new_page(viewport={"width":1240,"height":860}); errs=[]; pg.on("pageerror",lambda e:errs.append(str(e)))
  pg.goto("file://" + __import__("os").path.abspath(__import__("os").path.join(__import__("os").path.dirname(__file__), "..", "public", "evbot.html")) + ""); pg.wait_for_timeout(500)
  pg.evaluate("document.documentElement.setAttribute('data-theme','dark')")
  pg.evaluate("""cards=>{ ME={can_write:true,can_approve:true,role:'admin'}; CL_ON=true;
     api=async(p,b)=>{ if(p==='cl-value'){ const red=!window.__okcard; return {configured:true,ok:true,value:red?77:78,last_sale:new Date(Date.now()-95*864e5).toISOString().slice(0,10),confidence:red?2:4}; } return {}; };
     const base=api; api=async(p,b)=>{ if(p==='find') return {scope:'warehouse',total:cards.length,ms:1,has_filter:true,parsed:{filters:{player:'burrow'},post_filters:{}},cards:JSON.parse(JSON.stringify(cards)),queries:[],target_ev:null,missing:[]}; return base(p,b); };
     S=null; return find('burrow chase'); }""",cards)
  pg.wait_for_timeout(800)
  pg.evaluate("id=>showInfo(id)",cards[0]["item_id"]); pg.wait_for_timeout(700)
  check("red box", pg.evaluate("()=>document.querySelector('#info .infoedit').classList.contains('dblcheck')"), True)
  check("says double check comp", pg.evaluate("()=>/Double check comp/.test(document.getElementById('ieFlag').textContent)"), True)
  pg.evaluate("()=>document.activeElement&&document.activeElement.blur()")
  pg.screenshot(path="dblcheck_1_red.png")
  pg.fill("#ieEv","70"); pg.click("#ieOk"); pg.wait_for_timeout(400)
  check("confirm pops up after typing 70", pg.evaluate("()=>document.getElementById('dlg').open"), True)
  check("popup asks if EV is validated", pg.evaluate("()=>/Is this EV validated/.test(document.getElementById('dlgBody').textContent)"), True)
  pg.screenshot(path="dblcheck_2_confirm.png")
  pg.click("#dlgNo"); pg.wait_for_timeout(300)
  check("Go back: nothing saved, still on Burrow", pg.evaluate("id=>[!!(S.over.get(id)||{}).ev, document.getElementById('info').dataset.card===id]",cards[0]["item_id"]), [False,True])
  pg.click("#ieOk"); pg.wait_for_timeout(300); pg.click("#dlgYes"); pg.wait_for_timeout(500)
  check("Confirm EV: saved $70 and moved to next card", pg.evaluate("id=>[(S.over.get(id)||{}).ev, document.getElementById('info').dataset.card]",cards[0]["item_id"]), ["70",cards[1]["item_id"]])
  # Use CL value path on the flagged card
  pg.evaluate("id=>{CLOK.clear(); S.over.delete(id); document.getElementById('info').close(); showInfo(id);}",cards[0]["item_id"]); pg.wait_for_timeout(600)
  pg.click("#ieClUse"); pg.click("#ieOk"); pg.wait_for_timeout(400)
  check("Use CL value → confirm pops up too", pg.evaluate("()=>document.getElementById('dlg').open"), True)
  pg.click("#dlgYes"); pg.wait_for_timeout(400)
  check("CL value saved as-is", pg.evaluate("id=>evOf(S.matched.find(c=>c.item_id===id))",cards[0]["item_id"]), 77)
  # a card that isn't flagged: no popup
  pg.evaluate("id=>{window.__okcard=true; document.getElementById('info').close(); showInfo(id);}",cards[1]["item_id"]); pg.wait_for_timeout(600)
  check("not flagged: normal green box", pg.evaluate("()=>document.querySelector('#info .infoedit').classList.contains('dblcheck')"), False)
  pg.fill("#ieEv","75"); pg.click("#ieOk"); pg.wait_for_timeout(400)
  check("not flagged: no popup", pg.evaluate("()=>document.getElementById('dlg').open"), False)
  # the flag goes with the submit
  pg.evaluate("()=>{ window.__calls=[]; const b0=api; api=async(p,b)=>{ window.__calls.push([p,JSON.parse(JSON.stringify(b||{}))]); return b0(p,b); }; }")
  pg.evaluate("()=>{ const d=document.getElementById('info'); if(d.open) d.close(); return run(S.rows.filter(r=>S.selected.has(r.item_id)),true); }"); pg.wait_for_timeout(600)
  body=pg.evaluate("()=>{const c=window.__calls.find(c=>c[0]==='apply'||c[0]==='submit-tasks'); return c&&c[1];}")
  v=(body or {}).get("values",{}).get(cards[0]["item_id"],{})
  check("submit carries the flag", v.get("dbl_check"), "CL confidence 2/5 · CL $77 is 22% below old EV $99")
  # Approve page: flagged rows are red and need "Validated — approve"
  pg.evaluate("""()=>{ const rows=[{run_id:'r1',item_id:'a1',label:'4225660 · 2020 Panini Contenders Optic Joe Burrow #81 PSA 9',new_ev:70,previous_ev:99,last_comp:70,note:'mcp done',submitted_by:'Alan Bailey',submitted_at:new Date().toISOString(),status:'submitted',dbl_check:'CL confidence 2/5 · CL $77 is 22% below old EV $99'},
      {run_id:'r1',item_id:'a2',label:'4225661 · 2021 Donruss JaMarr Chase #10 PSA 10',new_ev:75,previous_ev:80,last_comp:75,note:'mcp done',submitted_by:'Alan Bailey',submitted_at:new Date().toISOString(),status:'submitted',dbl_check:null}];
      ME.can_team=true; api=async(p,b)=>p.startsWith('approvals')?JSON.parse(JSON.stringify(rows)):(p==='approve'?{approved:2,failed:0,approved_ids:['a1','a2']}:{});
      const d=document.getElementById('info'); if(d.open) d.close();
      document.querySelectorAll('[id^=tab-]').forEach(t=>t.hidden=true); document.getElementById('tab-approve').hidden=false; const bar=document.getElementById('bar'); if(bar) bar.hidden=true; A.rows=[]; return loadApprovals(); }""")
  pg.wait_for_timeout(500)
  check("Approve: flagged row is red", pg.evaluate("()=>document.querySelector('tr[data-id=a1]').classList.contains('dblrow')"), True)
  check("Approve: other row normal", pg.evaluate("()=>document.querySelector('tr[data-id=a2]').classList.contains('dblrow')"), False)
  pg.screenshot(path="dblcheck_3_approve_red.png")
  pg.click("#aall"); pg.wait_for_timeout(400)
  check("Approve all asks to validate", pg.evaluate("()=>[document.getElementById('dlgTitle').textContent, document.getElementById('dlgYes').textContent]"), ["Double check comp — 1 of 2","Validated — approve"])
  pg.screenshot(path="dblcheck_4_approve_confirm.png")
  pg.click("#dlgYes"); pg.wait_for_timeout(500)
  print("ERRS",errs[:3]); b.close()
print(f"{sum(res)}/{len(res)} passed")
