'use strict';

// The barcode switch in Settings → General.
const barcodeCard = (s) =>
  `<h3 style="margin-bottom:10px">${say('Barcodes', 'الباركود')}</h3><label class="check"><input type="checkbox" name="barcode_sales" ${s.barcode_sales === '1' ? 'checked' : ''}> ${say('Sell with a barcode scanner', 'البيع بقارئ الباركود')}</label>`;
