from playwright.sync_api import sync_playwright
cards=[]; i=0
def add(player,num,grade,n):
    global i
    for _ in range(n):
        cards.append(dict(item_id=f"00000000-0000-4000-8000-{i:012d}",player_name=player,set_name="2025 Pokemon SV",sport="pokemon",set_number=num,parallel_name=None,grade=f"psa {grade}",grading_company="psa",ev=100,ev_date="2026-11-20",ev_source="approved",ev_age_days=9,last_comp=100,tag="pl_recomp",status="hidden",cert=str(1000+i),ac=str(5000+i))); i+=1
add("Cynthia's Garchomp ex","232","10",25); add("Cynthia's Garchomp ex","232","9",3)
add("Moltres GX","SM210","10",23); add("Moltres GX","SM210","9",3)
add("Arceus VSTAR","GG70","10",19); add("Arceus VSTAR","GG70","9",3)
add("Zekrom","100","10",30); add("Abra","1","10",2)
res=[]
def check(n,g,e): ok=g==e; res.append(ok); print("PASS" if ok else "FAIL",n,"" if ok else (g,e))
with sync_playwright() as p:
  b=p.chromium.launch(); pg=b.new_page(viewport={"width":1200,"height":1000})
  errs=[]; pg.on("pageerror",lambda e:errs.append(str(e)))
  pg.goto("file://" + __import__("os").path.abspath(__import__("os").path.join(__import__("os").path.dirname(__file__), "..", "public", "evbot.html")) + ""); pg.wait_for_timeout(500)
  pg.evaluate("document.documentElement.setAttribute('data-theme','dark')")
  pg.evaluate("""cards=>{ try{localStorage.removeItem('evbot_vsort')}catch{}; VSORT={k:'group',d:-1}; ME={can_write:true,can_approve:true,role:'admin'};
    api=async(p)=>p==='find'?{scope:'warehouse',total:cards.length,ms:1,has_filter:true,parsed:{filters:{tag:'pl_recomp'},post_filters:{}},cards:JSON.parse(JSON.stringify(cards)),queries:[],target_ev:null,missing:[]}:{};
    S=null; return find('tag pl_recomp'); }""",cards)
  pg.wait_for_timeout(800)
  copies=lambda: pg.evaluate("()=>[...document.querySelectorAll('.kindpick')].map(b=>Number(b.lastElementChild.textContent.split(' of ').pop()))")
  print("grouped:",copies())
  pg.click('[data-vsort="copies"]'); pg.wait_for_timeout(200)
  c=copies(); check("copies: highest → lowest", c, sorted(c,reverse=True)); print(c)
  pg.evaluate("()=>{document.querySelector('.taglist.kinds').scrollTop=0}")
  pg.query_selector("#versionsBox").screenshot(path="versions_sorted_copies.png")
  pg.click('[data-vsort="copies"]'); pg.wait_for_timeout(200)
  c=copies(); check("click again: lowest → highest", c, sorted(c))
  pg.click('[data-vsort="name"]'); pg.wait_for_timeout(200)
  names=pg.evaluate("()=>[...document.querySelectorAll('.kindpick')].map(b=>b.dataset.kind)")
  check("card A→Z", names, sorted(names))
  pg.click('[data-vsort="copies"]'); pg.wait_for_timeout(200)
  check("sort remembered", pg.evaluate("()=>JSON.parse(localStorage.getItem('evbot_vsort'))"), {"k":"copies","d":-1})
  pg.evaluate("()=>{ bindVersions(); }")
  check("live refresh binding no longer loops", errs, [])
  first=pg.evaluate("()=>document.querySelector('.kindpick').dataset.kind")
  pg.click(".kindpick >> nth=0"); pg.wait_for_timeout(300)
  check("clicking a version still works", pg.evaluate("()=>S.kind"), first)
  b.close()
print(f"{sum(res)}/{len(res)} passed")
