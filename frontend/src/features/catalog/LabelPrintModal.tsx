import { useEffect, useMemo, useState } from 'react';
import { Icon } from '../../components/Icon';
import { ModalDialog } from '../../components/ModalDialog';
import {
  encodeCode128B,
  encodeQrMatrix,
  isValidCode128BValue,
  qrMatrixToPath,
  type Code128Spec,
} from '../../lib/barcodes';
import type { ProductResponse } from '../../lib/types';

interface LabelPrintModalProps {
  product: ProductResponse | null;
  onClose: () => void;
}

interface LabelTileProps {
  sku: string;
  name: string;
  bin: string;
  barcodeValue: string;
  code128: Code128Spec | null;
  qrPath: string | null;
  qrFullSize: number;
}

function LabelTile({
  sku,
  name,
  bin,
  barcodeValue,
  code128,
  qrPath,
  qrFullSize,
}: LabelTileProps) {
  return (
    <div className="print-label-tile rounded-control border border-line bg-white p-3.5 text-[#111111]">
      <div className="flex items-baseline justify-between gap-2 border-b border-[#e5e5e5] pb-2">
        <span className="font-mono text-sm font-bold text-[#111111]">{sku}</span>
        <span className="font-mono text-xs text-[#444444]">Bin: {bin || 'Unassigned'}</span>
      </div>
      <p className="mt-1.5 truncate text-xs font-medium text-[#111111]" title={name}>
        {name}
      </p>

      <div className="mt-3 flex items-center justify-between gap-3">
        <div className="min-w-0 flex-1">
          {code128 ? (
            <svg
              role="img"
              aria-label={`Code 128 barcode for ${barcodeValue}`}
              viewBox={`0 0 ${code128.totalModules} 52`}
              shapeRendering="crispEdges"
              className="h-12 w-full bg-white"
            >
              <rect width={code128.totalModules} height={52} fill="#ffffff" />
              {code128.bars.map((bar, idx) => (
                <rect key={idx} x={bar.x} y={0} width={bar.w} height={52} fill="#000000" />
              ))}
            </svg>
          ) : (
            <div className="flex h-12 items-center justify-center rounded border border-dashed border-[#cccccc] px-2 text-center text-[11px] text-[#555555]">
              1D barcode unavailable (ASCII required)
            </div>
          )}
          <p className="mt-1 text-center font-mono text-xs tabular-nums text-[#111111]">
            {barcodeValue}
          </p>
        </div>

        {qrPath ? (
          <svg
            role="img"
            aria-label={`QR code for ${sku}`}
            viewBox={`0 0 ${qrFullSize} ${qrFullSize}`}
            shapeRendering="crispEdges"
            className="h-[72px] w-[72px] shrink-0 bg-white"
          >
            <rect width={qrFullSize} height={qrFullSize} fill="#ffffff" />
            <path d={qrPath} fill="#000000" />
          </svg>
        ) : (
          <div className="flex h-[72px] w-[72px] shrink-0 items-center justify-center rounded border border-dashed border-[#cccccc] p-1 text-center text-[11px] text-[#555555]">
            QR too long
          </div>
        )}
      </div>
    </div>
  );
}

export function LabelPrintModal({ product, onClose }: LabelPrintModalProps) {
  const [copies, setCopies] = useState(1);

  useEffect(() => {
    if (product) {
      setCopies(1);
    }
  }, [product]);

  const encoded = useMemo(() => {
    if (!product) {
      return null;
    }
    const barcodeValue = product.barcode || product.sku;
    let code128: Code128Spec | null = null;
    let code128Error: string | null = null;
    if (isValidCode128BValue(barcodeValue)) {
      code128 = encodeCode128B(barcodeValue);
    } else {
      code128Error =
        'Barcode contains characters unsupported by Code-128B. Update the barcode to printable ASCII to print a 1D barcode.';
    }

    const qrPayload = `SKU:${product.sku}|BC:${barcodeValue}|BIN:${product.bin_location || 'UNASSIGNED'}`;
    let qrPath: string | null = null;
    let qrFullSize = 29;
    let qrError: string | null = null;
    try {
      const qrMatrix = encodeQrMatrix(qrPayload);
      qrPath = qrMatrixToPath(qrMatrix);
      qrFullSize = qrMatrix.size + qrMatrix.quietZone * 2;
    } catch (err) {
      qrError = err instanceof Error ? err.message : 'Unable to encode QR payload.';
    }

    return { barcodeValue, code128, code128Error, qrPath, qrFullSize, qrError };
  }, [product]);

  if (!product || !encoded) {
    return null;
  }

  const safeCopies = Math.min(24, Math.max(1, Math.trunc(copies) || 1));

  return (
    <ModalDialog
      open={Boolean(product)}
      onClose={onClose}
      title="Print SKU labels"
      subtitle={`${product.sku} · Code-128B and QR bin label`}
      maxWidthClass="max-w-2xl"
      printable
    >
      <div className="app-chrome space-y-4">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <label htmlFor="label-copies" className="mb-1 block text-xs font-medium text-primary">
              Label copies (1 to 24)
            </label>
            <input
              id="label-copies"
              type="number"
              min={1}
              max={24}
              value={copies}
              onChange={(event) => {
                const parsed = Number.parseInt(event.target.value, 10);
                setCopies(Number.isFinite(parsed) ? Math.min(24, Math.max(1, parsed)) : 1);
              }}
              className="w-24 rounded-control border border-line bg-page px-2.5 py-1.5 font-mono text-[16px] tabular-nums text-primary sm:text-sm"
            />
          </div>

          <p className="text-xs text-quiet">
            Monochrome label sheet formats automatically when printed.
          </p>
        </div>

        {(encoded.code128Error || encoded.qrError) && (
          <div
            role="alert"
            className="space-y-1 rounded-control border border-state-warning bg-page px-3 py-2 text-xs text-state-warning"
          >
            {encoded.code128Error && <p>{encoded.code128Error}</p>}
            {encoded.qrError && <p>{encoded.qrError}</p>}
          </div>
        )}

        <div>
          <p className="mb-2 text-xs font-medium text-quiet">Preview</p>
          <div className="max-w-md">
            <LabelTile
              sku={product.sku}
              name={product.name}
              bin={product.bin_location}
              barcodeValue={encoded.barcodeValue}
              code128={encoded.code128}
              qrPath={encoded.qrPath}
              qrFullSize={encoded.qrFullSize}
            />
          </div>
        </div>

        <div className="flex items-center justify-end gap-2 border-t border-line pt-4">
          <button
            type="button"
            onClick={onClose}
            className="rounded-control border border-line bg-page px-3.5 py-1.5 text-sm font-medium text-primary hover:bg-elevated transition-colors duration-150 motion-reduce:transition-none"
          >
            Close
          </button>
          <button
            type="button"
            onClick={() => window.print()}
            className="inline-flex items-center gap-1.5 rounded-control bg-primary px-3.5 py-1.5 text-sm font-medium text-page hover:opacity-90 transition-opacity duration-150 motion-reduce:transition-none"
          >
            <Icon name="printer" size={15} />
            <span>Print labels</span>
          </button>
        </div>
      </div>

      <div className="hidden print-label-sheet">
        {Array.from({ length: safeCopies }).map((_, index) => (
          <LabelTile
            key={index}
            sku={product.sku}
            name={product.name}
            bin={product.bin_location}
            barcodeValue={encoded.barcodeValue}
            code128={encoded.code128}
            qrPath={encoded.qrPath}
            qrFullSize={encoded.qrFullSize}
          />
        ))}
      </div>
    </ModalDialog>
  );
}
