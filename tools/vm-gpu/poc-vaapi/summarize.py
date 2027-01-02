import json,sys,statistics as st
from collections import defaultdict
rows=defaultdict(list)
for f in sys.argv[1:]:
    for l in open(f):
        r=json.loads(l); rows[(r['scenario'],r['mode'])].append(r)
med=lambda v: st.median(v) if v else float('nan')
sc=list(dict.fromkeys(k[0] for k in rows)); mo=list(dict.fromkeys(k[1] for k in rows))
for s in sc:
    for m in mo:
        rs=rows.get((s,m),[])
        if not rs: continue
        enc=[[x for x in r['results'] if x['encoder']!='none'] for r in rs]; dr=[[x for x in r['results'] if x['encoder']=='none'] for r in rs]
        o=f"{s:16} {m:16}"
        if enc[0]:
            tot=[sum(x['fps'] for x in e) for e in enc]
            o+=f" enc total {med(tot):6.1f} ({min(tot):.0f}-{max(tot):.0f}) fps, each {med([x['fps'] for e in enc for x in e]):5.1f}; encode p50 {med([x['encode_ms']['p50'] for e in enc for x in e]):5.1f} p95 {med([x['encode_ms']['p95'] for e in enc for x in e]):5.1f}"
        if dr[0]:
            o+=f" | draw-only {med([x['fps'] for e in dr for x in e]):.1f} fps p95 {med([x['frame_ms']['p95'] for e in dr for x in e]):.1f} max {max(x['frame_ms']['max'] for e in dr for x in e):.0f} ms"
        o+=f"  [load {min(r['load'] for r in rs):.0f}-{max(r['load'] for r in rs):.0f}]"
        print(o)
