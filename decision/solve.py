"""Two-period allocation. All quantities and prices are whole units."""
import json
import sys
from ortools.sat.python import cp_model

def optimize(p, mode):
    model = cp_model.CpModel()
    make = [model.new_int_var(0, p[k], k) for k in ('earlyCap','lateCap')]
    buy = [model.new_int_var(0, p[k] if mode == 'combined' else 0, k)
           for k in ('earlyBuy','lateBuy')]
    model.add(sum(make)*p['per'] <= p['parts'])
    cost = sum(make)*p['makeCost'] + sum(buy)*p['buyCost']
    model.add(cost <= p['budget'])
    early = p['stock'] + make[0]+buy[0]
    total = early + make[1]+buy[1]
    due = p['early']+p['late']
    gap1 = model.new_int_var(0,p['early'],'first_due')
    gap2 = model.new_int_var(0,due,'final_due')
    reserve = model.new_int_var(0,p['reserve'],'reserve_gap')
    model.add_max_equality(gap1,[0,p['early']-early])
    model.add_max_equality(gap2,[0,due-total])
    model.add_max_equality(reserve,[0,p['reserve']-total+due-gap2])
    solver = cp_model.CpSolver()
    solver.parameters.num_search_workers = 1
    solver.parameters.max_time_in_seconds = 1
    # Exact lexicographic objectives avoid mixing money with units of service.
    for objective in (gap1, gap2, reserve, cost, sum(buy), make[0]+buy[0], -make[0]):
        model.minimize(objective)
        if solver.solve(model) != cp_model.OPTIMAL:
            raise RuntimeError('Optimization did not reach proven optimality')
        model.add(objective == solver.value(objective))
    v = solver.value
    return dict(mode=mode,make=list(map(v,make)),buy=list(map(v,buy)),
                cost=v(cost),earlyGap=v(gap1),gap=v(gap2),reserveGap=v(reserve),
                stock=max(0,v(total)-due),remainingParts=p['parts']-v(sum(make))*p['per'])

def compare(p):
    return [dict(mode='stock',make=[0,0],buy=[0,0],cost=0,
            earlyGap=max(0,p['early']-p['stock']),gap=max(0,p['early']+p['late']-p['stock']),
            stock=max(0,p['stock']-p['early']-p['late']),
            reserveGap=max(0,p['reserve']-max(0,p['stock']-p['early']-p['late'])),
            remainingParts=p['parts']),optimize(p,'internal'),optimize(p,'combined')]

if __name__=='__main__':
    print(json.dumps(compare(json.load(sys.stdin))))
