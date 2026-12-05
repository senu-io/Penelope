import { Link, useSearchParams } from 'react-router-dom';

export type PlaceholderSection = 'catalog' | 'ledger' | 'audit' | 'admin';

const SECTION_COPY: Record<PlaceholderSection, { title: string; description: string }> = {
  catalog: {
    title: 'Catalog',
    description:
      'Product catalog search, category management, SKU editing, barcode labels, and CSV/JSON import and export are scheduled for Module 5.',
  },
  ledger: {
    title: 'Stock ledger',
    description:
      'Stock receipts, dispatches, cycle counts, damage adjustments, and full ledger history are scheduled for Module 5.',
  },
  audit: {
    title: 'Audit log',
    description:
      'Chronological security and inventory audit trail with actor and action filters is scheduled for Module 5.',
  },
  admin: {
    title: 'Access & API keys',
    description:
      'User role management, password resets, and scoped machine API key issuance are scheduled for Module 5.',
  },
};

export function Module5PlaceholderPage({ section }: { section: PlaceholderSection }) {
  const [searchParams] = useSearchParams();
  const sku = searchParams.get('sku');
  const copy = SECTION_COPY[section];

  return (
    <section className="max-w-2xl rounded-panel border border-line bg-surface p-6">
      <h1 className="text-xl font-semibold text-primary">{copy.title}</h1>
      <p className="mt-2 text-sm text-quiet">{copy.description}</p>
      {sku && (
        <p className="mt-3 text-xs text-quiet">
          Selected SKU: <span className="font-mono text-primary">{sku}</span>
        </p>
      )}
      <div className="mt-5">
        <Link
          to="/"
          className="inline-flex items-center rounded-control border border-line bg-page px-3.5 py-1.5 text-sm font-medium text-primary hover:bg-elevated transition-colors duration-150 motion-reduce:transition-none"
        >
          Return to Overview
        </Link>
      </div>
    </section>
  );
}
