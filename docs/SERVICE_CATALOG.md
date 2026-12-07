# Department service catalog and price control

Service categories are scoped per branch and cover outpatient clinics, emergency, laboratory, radiology, pharmacy, inpatient rooms, intermediate care, intensive care, nursery, and dialysis.

Only users with the settings:prices permission can create catalog services or change prices. Each price change records the previous and new price, the actor, reason, and timestamp in the append-only service_price_history table.

Reception invoices submit serviceId and quantity only. The API resolves the current active service price on the server, verifies branch ownership, and snapshots the service name and price into invoice_items. Client-supplied descriptions and amounts are not accepted as invoice pricing inputs.

## Open-price services (the doctor decides the price)

Some services (for example stitches) have no fixed price: the doctor decides it and reception executes. Management marks such a service as open from the services screen ("سعر الطبيب") and sets a minimum and maximum (`services.price_mode = 'open'`, `min_price`, `max_price`). Every other service stays `fixed` and its price can never be sent by the client.

When reception adds an open service to an invoice the screen requires three things, and the API enforces them again:

- the price the doctor decided (`unitPrice`, multiplied by the quantity)
- the doctor who decided it (`priceDoctor`, `user:<id>` or `employee:<id>`, must be an active doctor)
- a short note (`priceNote`, for example "5 stitches - cut wound")

A price inside the range is accepted. A price outside it is rejected with `requiresPriceApproval` unless a supervisor with `price:approve` (reception supervisor, general manager, financial director) supplies `priceApprovalUsername` / `priceApprovalPassword`. The approver can never be the user who entered the price.

Each invoice line records `price_source` (`catalog` or `doctor`), the deciding doctor (id and name snapshot), the note, who entered it and who approved it, and an `invoice.open_price` audit entry is written. The treasury sees the doctor's name and note next to the line. Contract prices do not apply to open lines (the entered price is used, then the contract coverage percentage applies to the invoice total as usual). The doctor's share keeps following the existing doctor-statement rules and is computed from the actual line amount.
