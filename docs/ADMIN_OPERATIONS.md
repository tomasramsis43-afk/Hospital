# Administrative operations

The administrative director's areas: maintenance, hotel services, fleet, security, compliance, fixed assets, admin purchasing, complaints and inter-department transactions. Each area is a screen under the **Administrative affairs** group. Every area also reports into the **Administrative indicators** page and the **Administrative daily report**.

## Screens

| Screen | Tabs |
|---|---|
| `maintenance` | Work orders (faults, response and repair time) · Preventive plans · Execution log · Utility bills · Maintenance indicators · Utilities report |
| `complaints` | Complaints and suggestions (assign, resolve, close with satisfaction; overdue after 72 h) · Indicators |
| `security` | Visitor log (check-in/out) · Security incidents · Indicators |
| `compliance` | Licenses (renewal window) · Service contracts · Monthly SLA evaluations · Inspections · Findings · Indicators |
| `hotel-services` | Meals · Laundry batches (sent = received + lost) · Linen stock · Cleaning rounds · Pest control · Waste · Indicators |
| `fleet` | Vehicles · Trips (odometer) · Fuel · Vehicle maintenance · Traffic violations · Indicators |
| `fixed-assets` | Register (purchase entry, custody transfer, disposal, history) · Monthly depreciation · Indicators |
| `admin-purchasing` | Purchasing report (request → order → receipt, aging, department consumption) · Supply issues to departments · Petty cash funds · Fund entries |
| `transactions` | Inter-department memos and requests (forward, complete; where each one waits) · Indicators |
| `admin-kpis` | Every area report the user may open, on one page |

All registers use one engine (`apps/server/src/modules/admin-ops/engine.js`), and the registers are declared in `registers.js`. Each register has typed fields, status actions with allowed transitions, branch checks and an audit log for every write. The front end is generic (`apps/web-react/src/admin-ops/`).

## Roles

New roles:

- `facility_engineer`: work orders, preventive maintenance, utilities.
- `services_supervisor`: hotel services and fleet.
- `security_officer`: visitors and incidents.

Every staff role can report a fault (`workorder:create`) and open a transaction (`transaction:create`). Patient-facing roles can record complaints. The admin director runs every area, but cannot issue or settle petty cash; finance does that (`pettycash:manage`).

`GET /api/admin-ops/access` tells the screen which tabs to show.

## Accounting

| Event | Entry |
|---|---|
| Asset purchase | Dr 1600 / Cr 1110, 1200 or 3300 |
| Monthly depreciation (straight line, from the month after purchase, once per asset per month) | Dr 5400 / Cr 1690 |
| Disposal | Remove cost and accumulated depreciation; gain to 4320, loss to 5410 |
| Petty cash issue | Dr 1500 / Cr 1110 or 1200 (within the fund limit) |
| Petty cash settlement | Dr expense accounts / Cr 1500 |
| Petty cash return | Dr 1110 or 1200 / Cr 1500 |
| Supply issue to a department | The usual stock issue entry; the receiving department is kept for the consumption report |

The drawer cash account (1100) and the other reconciled accounts are never touched.

## Daily report

`/api/reports/admin-daily` now also returns:

- open facility work orders;
- the day's complaints, and how many open complaints are over 72 h;
- alerts: expiring licenses, overdue preventive maintenance, overdue inspection findings, visitors inside, vehicles out.

## Tests

- `apps/server/test/admin-ops.test.js`
- `apps/server/test/admin-daily.test.js`
