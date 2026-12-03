# Department service catalog and price control

Service categories are scoped per branch and cover outpatient clinics, emergency, laboratory, radiology, pharmacy, inpatient rooms, intermediate care, intensive care, nursery, and dialysis.

Only users with the settings:prices permission can create catalog services or change prices. Each price change records the previous and new price, the actor, reason, and timestamp in the append-only service_price_history table.

Reception invoices submit serviceId and quantity only. The API resolves the current active service price on the server, verifies branch ownership, and snapshots the service name and price into invoice_items. Client-supplied descriptions and amounts are not accepted as invoice pricing inputs.
