"""Regenerate the data and figure for the Galley thermal-flexibility paper.
Run with Python 3.9+ from any directory. Uses only the standard library.
"""

import csv
import json
import math
from pathlib import Path

ROOT = Path(__file__).resolve().parent
T_OUT = 5.0          # °C
T_SET = 21.0         # °C
T_MIN = 20.0         # °C, scenario screening threshold
C = 4.0              # kWh/K
UA = 0.22            # kW/K
COP = 3.0
P_MAX = 4.0          # kW electric
P_PREHEAT = 3.0      # kW electric
TAU = C / UA         # h

POLICIES = (
    ("Reference", "#667381", "4 3"),
    ("Coast only", "#a54c16", "2 2"),
    ("Preheat + coast", "#117b71", ""),
)


def advance(initial, power, duration):
    equilibrium = T_OUT + COP * power / UA
    return equilibrium + (initial - equilibrium) * math.exp(-duration / TAU)


def recovery_power(initial):
    decay = math.exp(-1 / TAU)
    equilibrium = (T_SET - initial * decay) / (1 - decay)
    return UA * (equilibrium - T_OUT) / COP


def below_floor_at(initial):
    return TAU * math.log((initial - T_OUT) / (T_MIN - T_OUT))


def calculate():
    hold = UA * (T_SET - T_OUT) / COP
    samples = [k / 60 for k in range(241)]
    results = []
    for (name, *_), powers_before in zip(POLICIES, ((hold, hold), (hold, 0), (P_PREHEAT, 0))):
        charge, event = powers_before
        start = advance(T_SET, charge, 1)
        end = advance(start, event, 2)
        recovery = recovery_power(end)
        assert 0 < recovery <= P_MAX
        assert math.isclose(advance(end, recovery, 1), T_SET, abs_tol=1e-10)
        temperatures = [
            advance(T_SET, charge, t) if t <= 1 else
            advance(start, event, t - 1) if t <= 3 else
            advance(end, recovery, t - 3)
            for t in samples
        ]
        results.append({
            "name": name,
            "event_start": start,
            "event_min": min(start, end),
            "event_end": end,
            "event_energy": event * 2,
            "total_energy": charge + event * 2 + recovery,
            "charge_power": charge,
            "recovery_power": recovery,
            "limit_hours": below_floor_at(start) if event == 0 else None,
            "temperatures": temperatures,
        })
    assert results[1]["event_min"] < T_MIN < results[2]["event_min"]
    return samples, results


def draw(samples, results):
    width, height = 396, 190
    left, right, top, bottom = 42, 382, 18, 142
    x = lambda time: left + (right - left) * time / 4
    y = lambda temp: bottom - (bottom - top) * (temp - 18.5) / 4.5
    svg = [
        f'<svg xmlns="http://www.w3.org/2000/svg" width="{width}" height="{height}" '
        f'viewBox="0 0 {width} {height}">',
        '<rect width="100%" height="100%" fill="white"/>',
        f'<rect x="{x(1)}" y="{top}" width="{x(3)-x(1)}" height="{bottom-top}" fill="#eef7f5"/>',
        '<g font-family="Libertinus Serif, serif" font-size="12" fill="#263643">',
    ]
    for t in (19, 20, 21, 22, 23):
        yy = y(t)
        if t == T_MIN:
            svg.append(f'<path d="M{left} {yy}H{right}" stroke="#b7663b" stroke-dasharray="4 3"/>')
        else:
            svg.append(f'<path d="M{left} {yy}H{right}" stroke="#dce4e8"/>')
        svg.append(f'<text x="34" y="{yy + 4}" text-anchor="end">{t}</text>')
    svg.extend([
        f'<path d="M{left} {top}V{bottom}H{right}" stroke="#667381" fill="none"/>',
        '<text x="11" y="16">°C</text>',
        f'<text x="{x(2)}" y="{top+12}" text-anchor="middle">Curtailment window</text>',
    ])
    for t in range(5):
        label = f'{t} h' if t == 4 else str(t)
        svg.append(f'<text x="{x(t)}" y="156" text-anchor="middle">{label}</text>')
    for (_, color, dash), result in zip(POLICIES, results):
        points = " ".join(f"{x(t):.2f},{y(v):.2f}" for t, v in zip(samples, result["temperatures"]))
        svg.append(f'<polyline points="{points}" fill="none" stroke="{color}" '
                   f'stroke-width="2.5" stroke-dasharray="{dash}"/>')
    for start, (label, color, dash) in zip((45, 135, 232), POLICIES):
        svg.append(f'<path d="M{start} 175h17" stroke="{color}" stroke-width="2.5" stroke-dasharray="{dash}"/>')
        svg.append(f'<text x="{start+23}" y="179">{label}</text>')
    svg.append("</g></svg>")
    return "\n".join(svg) + "\n"


def main():
    samples, results = calculate()
    with (ROOT / "temperature.csv").open("w", newline="") as out:
        writer = csv.writer(out, lineterminator="\n")
        writer.writerow(("time_h", "reference_deg_c", "coast_only_deg_c", "preheat_coast_deg_c"))
        for t, *temps in zip(samples, *(row["temperatures"] for row in results)):
            writer.writerow([f"{t:.6f}", *(f"{v:.6f}" for v in temps)])
    summary = [{key: round(value, 6) if isinstance(value, float) else value
                for key, value in row.items() if key != "temperatures"}
               for row in results]
    (ROOT / "results.json").write_text(json.dumps(summary, indent=2) + "\n")
    (ROOT / "temperature.svg").write_text(draw(samples, results))


if __name__ == "__main__":
    main()
