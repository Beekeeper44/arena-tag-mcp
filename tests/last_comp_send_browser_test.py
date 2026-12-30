import os,sys
from playwright.sync_api import sync_playwright
H="file://"+os.path.abspath(os.path.join(os.path.dirname(__file__),"..","public","evbot.html"))
def card(i,lc,ev=175): return dict(item_id=f"00000000-0000-4000-8000-{i:012d}",player_name=f"M Charizard EX {i}",set_name="2016 Pokemon XY Evolutions",sport="pokemon",grade="psa 10",grading_company="psa",ev=ev,ev_date="2026-12-09",ev_source="approved",ev_age_days=8,last_comp=lc,tag="",status="hidden",set_number="13",cert=str(56604478+i),ac=str(i))
cards=[card(1,220),card(2,None),card(3,220)]
res=[]
def check(n,g,e): ok=g==e; res.append(ok); print("PASS" if ok else "FAIL",n,"" if ok else (g,e))
with sync_playwright() as p:
  b=p.chromium.launch(); pg=b.new_page(); errs=[]; pg.on("pageerror",lambda e:errs.append(str(e)))
  pg.goto(H); pg.wait_for_timeout(500)
  pg.evaluate("""cards=>{ ME={can_write:true,can_approve:true,role:'admin'}; ARENA_ON=false; window.__calls=[];
    api=async(p,b)=>{ window.__calls.push([p,JSON.parse(JSON.stringify(b||{}))]); if(p==='find') return {scope:'warehouse',total:cards.length,ms:1,has_filter:true,parsed:{filters:{player:'charizard'},post_filters:{}},cards:JSON.parse(JSON.stringify(cards)),queries:[],target_ev:null,missing:[]}; return {status:'dry_run_completed'}; };
    S=null; return find('m charizard ex'); }""",cards)
  pg.wait_for_timeout(700)
  pg.evaluate("()=>{ S.target=199; S.over.set(S.rows[2].item_id,{lc:'250'}); return run(S.rows.filter(r=>S.selected.has(r.item_id)),true); }"); pg.wait_for_timeout(700)
  body=pg.evaluate("()=>window.__calls.find(c=>c[0]==='apply')[1]")
  v=body["values"]
  check("card with 'keep 220' sends 220", v[cards[0]["item_id"]]["last_comp"], 220)
  check("card with no last comp sends the EV", v[cards[1]["item_id"]]["last_comp"], 199)
  check("typed last comp wins", v[cards[2]["item_id"]]["last_comp"], 250)
  check("no page errors", errs, [])
  b.close()
print(f"{sum(res)}/{len(res)} passed")
