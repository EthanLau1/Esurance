"""Independent feasibility check. No assumed costs, suppliers, or sample values."""
import json
import sys
from ortools.sat.python import cp_model

p = json.load(sys.stdin)
model = cp_model.CpModel()
units = model.new_int_var(0, p['need'], 'units')
model.add(units <= p['weeks'] * p['weekly'])
if p['parts'] is not None:
    model.add(units * p['per'] <= p['parts'])
model.maximize(units)
solver = cp_model.CpSolver()
solver.parameters.num_search_workers = 1
solver.parameters.max_time_in_seconds = 2
if solver.solve(model) != cp_model.OPTIMAL:
    raise RuntimeError('No proven optimum')
print(json.dumps({'gap': p['need'] - solver.value(units)}))
