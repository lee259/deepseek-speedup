"""Optional independent integer model. Run with Python and z3-solver installed."""
from z3 import And, Bool, If, Implies, Ints, Not, Or, Solver, unsat


def prove(name, assumptions, claim):
    solver = Solver()
    solver.add(*assumptions, Not(claim))
    result = solver.check()
    if result != unsat:
        raise AssertionError((name, result, solver.model() if str(result) == "sat" else "unknown"))
    print("proved", name)


# One transition of a classic read streak. q counts reminders since reset.
count, n, q, r = Ints("count n q r")
valid = [n > 0, count == q*n+r, q >= 0, r >= 0, r < n]
fire = r+1 == n
next_q, next_r = If(fire, q+1, q), If(fire, 0, r+1)
prove("classic induction", valid,
      And(count+1 == next_q*n+next_r, next_r >= 0, next_r < n,
          (next_q > q) == (next_r == 0)))

# A sorted interval starts at a. All earlier starts are <= a. The previous
# rightmost interval therefore covers the entire overlap up to end.
a, b, end, x = Ints("a b end x")
start = If(end > a, end, a)
prove("new covered points", [a <= b],
      And(a <= x, x < b, x >= end) == And(start <= x, x < b))
prove("union increment", [a <= b],
      If(b > start, b-start, 0) == (b-a)-If(end <= a, 0, If(end >= b, b-a, end-a)))

# One signature. -1 means absent. A pending read can be consumed only once.
pending, version, seen, current = Ints("pending version seen current")
ok, invalidate = Bool("ok"), Bool("invalidate")
updated = If(Or(invalidate, Not(ok)), -1,
             If(And(pending == version, version >= 0), version, seen))
blocked = And(current >= 0, updated == current)
prove("new duplicate requires matching completion", [seen != current],
      Implies(blocked, And(ok, Not(invalidate), pending == version, current == version)))
prove("invalidation allows retry", [Or(invalidate, Not(ok))], Not(blocked))

last, turns, limit, gap = Ints("last turns limit gap")
checkpoint = And(turns >= limit, Or(last == 0, turns < last, turns-last >= gap))
prove("checkpoint spacing within monotone segment",
      [last > 0, turns >= last, gap > 0, turns < last+gap], Not(checkpoint))
