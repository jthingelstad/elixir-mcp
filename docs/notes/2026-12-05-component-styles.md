# 2026-12-05 — Split the component stylesheet by section

The component entry sheet imports its existing sections in cascade order.
The design census reads that order from both the split and historical
layouts. The Stats naming guard scans the design sources for selectors.
The compiled stylesheet matches the previous build byte for byte.
