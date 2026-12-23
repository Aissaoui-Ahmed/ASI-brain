# React & Vite Async State and PDF Generation Reference

## Async View Checklist
Every data-driven view should handle four explicit states:
1. **Loading**: Skeleton or spinner with accessible status (`aria-busy="true"`).
2. **Error**: User-friendly message with a retry action; never fail silently.
3. **Empty**: Clear empty-state prompt when the result set has 0 items.
4. **Success**: Strongly typed rendered data.

## Environment Variables (`VITE_*`)
- Everything prefixed with `VITE_` is embedded into the public client bundle.
- Store only public URLs, feature flags, or publishable keys in `VITE_*`; keep secret keys on the backend.

## PDF Export (`jsPDF` / `AutoTable`)
- Isolate PDF generation in `src/utils/pdf/`.
- Validate page margins, long-text wrapping, and multi-page table header repetition (`showHead: 'everyPage'`).
