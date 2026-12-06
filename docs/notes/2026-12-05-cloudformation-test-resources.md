# 2026-12-05 — Check CloudFormation resources by logical ID

The infrastructure tests parse the template once. Queue timeouts, function
concurrency, and retry limits read the declared resource properties. Assertions
on intrinsic functions use the source of the selected YAML node. The email
queue and the clan model queue now have independent timeout checks, and moving
a neighboring resource cannot change which settings a test sees.
