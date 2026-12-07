#import "journal-format.typ": style
#import "styles.typ": manuscript

#let simulations = json("results.json")
#let (reference, coast, preheat) = simulations
#let fmt(value) = {
  let parts = str(calc.round(value, digits: 2)).split(".")
  let frac = parts.at(1, default: "")
  parts.first() + "." + frac + "0" * (2 - frac.len())
}
#let delta = fmt(preheat.total_energy - reference.total_energy)
#let margin = fmt(preheat.event_min - 20)

#show: manuscript.with(
  style: style,
  title: [Shifting heat pump demand with thermal mass],
  authors: [Accapo demonstration],
  affiliation: [Original engineering simulation],
  abstract: [
    Preheating can move heat-pump demand outside a grid event by storing heat in a building.
    We compare three four-hour power schedules in a one-zone thermal model with a constant outdoor temperature.
    All schedules start and finish at 21 °C. A one-hour preheat followed by a two-hour curtailment
    shifts #fmt(reference.event_energy) kWh of electricity out of the event and keeps the zone above a 20 °C
    screening threshold. Curtailment without preheating falls to #fmt(coast.event_min) °C. The preheat schedule
    consumes #delta kWh more electricity over the full window than the steady reference.
    The case illustrates why assessments need to report temperature and recovery demand alongside event energy.
  ],
  keywords: ([demand response], [heat pump], [thermal mass], [load shifting]),
  highlights: (
    [A four-hour calculation compares three policies at equal initial and final temperatures.],
    [Preheating shifts #fmt(reference.event_energy) kWh out of the two-hour event.],
    [The preheated zone ends the event #margin °C above the screening threshold.],
  ),
)

= Introduction

Electric space heating can be interrupted for short periods because the temperature of a building does not respond instantly to a change in heat input. The useful interruption depends on the starting temperature, the rate of heat loss and the acceptable indoor conditions. Experimental studies use this relationship to assess flexibility from buildings and storage systems @chen2020. Here we isolate the building's thermal mass in a controlled numerical case.

Two practical questions motivate the comparison. Does a one-hour preheat keep a zone within a temperature constraint during a two-hour interruption? How much demand returns when the event ends? We evaluate both against a steady heating reference. A coast-only case shows how much of the flexibility in this scenario comes from charging the thermal mass in advance.

= Model and methods

== Zone heat balance

We use a single effective temperature $T$ for the zone air and its participating thermal mass. The energy balance follows the zone heat-balance formulation used in building energy models @energyplus, reduced to a constant outside temperature $T_"out"$, a linear heat-loss conductance $U A$, and a constant heat-pump coefficient of performance $eta$. There are no internal or solar gains.

$ C (dif T)/(dif t) = U A (T_"out" - T) + eta P. $ <balance>

In @balance, $C$ is the effective heat capacity in kWh/K and $P$ is electric power in kW. When $P$ is held constant over an interval of length $Delta t$, the solution is

$ T_(k+1) = T_"eq" + (T_k - T_"eq") exp(-Delta t U A / C), $ <transition>

where $T_"eq" = T_"out" + eta P / (U A)$. The update is evaluated analytically at each change in power. The plotted one-minute samples are evaluations of the same solution between those changes.

== Scenario and schedules

The hypothetical zone starts at 21 °C, outdoors remains at 5 °C, and $C = 4.0$ kWh/K, $U A = 0.22$ kW/K and $eta = 3.0$. The resulting time constant is 18.18 h. We screen against a 20 °C lower temperature bound during the event. This bound is a scenario input. A full comfort assessment would also consider factors such as radiant temperature and occupancy.

The four-hour window includes one hour of preparation, two hours of curtailment and one hour of recovery. The reference holds 21 °C at approximately #fmt(reference.charge_power) kW. The coast-only policy uses the same power in preparation and turns off at the start of the event. The preheat policy uses 3.00 kW in preparation and also turns off during the event. During recovery, each policy uses a constant power chosen using @transition to finish at 21 °C. All three recovery powers remain under the assumed 4.00 kW electrical limit.

= Results

The steady reference consumes #fmt(reference.event_energy) kWh during the grid event. Both curtailment policies eliminate that consumption, with different temperature trajectories. At the end of the interruption, the coast-only policy falls to #fmt(coast.event_min) °C and the preheated zone remains at #fmt(preheat.event_min) °C. The latter entered the event at #fmt(preheat.event_start) °C. See @temperature and @outcomes.

#figure(
  image("temperature.svg", width: 100%, alt: "Three indoor temperature trajectories over four hours. The two-hour shaded event begins after hour one. Coast-only drops below twenty degrees Celsius. The preheated trajectory remains above twenty degrees and all trajectories end at twenty-one degrees."),
  caption: [Simulated zone temperature. Shading marks curtailment, and the horizontal orange rule marks 20 °C.],
) <temperature>

#figure(
  table(
    columns: (1.3fr, 1fr, 1fr, 1fr),
    table.hline(stroke: .75pt + rgb("71818a")),
    table.header([*Policy*], [*Event min.*  (°C)], [*Recovery*  (kW)], [*Total*  (kWh)]),
    table.hline(stroke: .4pt + rgb("a6b0b5")),
    ..simulations.map(row => (
      [#row.name], [#fmt(row.event_min)], [#fmt(row.recovery_power)], [#fmt(row.total_energy)],
    )).flatten(),
    table.hline(stroke: .75pt + rgb("71818a")),
  ),
  caption: [Minimum event temperature, recovery power and four-hour electric energy.],
) <outcomes>

Restoring the original temperature requires #fmt(coast.recovery_power) kW in the coast-only case and #fmt(preheat.recovery_power) kW after preheating. The initial and final zone temperatures are equal in each case, so the four-hour energy difference comes from the heat lost to outdoors under different temperature trajectories. The #delta kWh increase for preheating is small in this case. The lower energy use of coasting reflects a colder zone and comes with a threshold violation.

= Discussion

An event-period energy metric alone would give the two curtailment policies the same rating. With the temperature screen applied, only the preheated policy is feasible for the full event. If the heat pump remained off, the coast-only trajectory would first reach 20 °C after #fmt(coast.limit_hours) h. The preheated trajectory would take #fmt(preheat.limit_hours) h under the same outdoor temperature. These bounds follow from @transition and give a direct check on the two-hour schedules.

Recovery matters at the system level. In this case preheating reduces the recovery peak relative to coasting and moves some demand into the preparation period. If many buildings shared that period, the resulting coincidence could move a grid constraint earlier. The value of the schedule would then depend on the event timing and the headroom available before and after it.

A one-state model omits delays between air and fabric temperatures. Weather, solar gains, defrost and variable heat-pump efficiency could all change the feasible event length and the energy comparison. This calculation is a reproducible scenario, with parameters chosen for illustration. Applying the result to a field site would require identification of the temperature dynamics and measurement of the recovery limit.

= Conclusion

For the modeled zone, a one-hour preheat enables a two-hour interruption while keeping the modeled zone above 20 °C. A comparison of curtailment strategies should include the minimum temperature, the full-window energy and recovery electrical power. Those quantities distinguish schedules with identical event-period energy reductions.

*Data and code availability.* The Accapo source bundle includes the scenario code, one-minute synthetic data, computed metrics and the vector figure. It uses no field measurements.
