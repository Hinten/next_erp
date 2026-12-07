# TikTok Shop CSV

The callable imports the Brazilian Seller Center **Aguardando envio** export. The
TikTok Shop channel screen uses the existing Functions deployment. Deploy
`importarPedidosTikTokCsv` before publishing the web screen. The operator needs
permission to read integrations and products and write customers, orders and
payments. Each account needs an issuing branch, a fiscal operation and a stock
depot.

The order key is `tiktok-<Order ID>`. Reuse it when API imports are added to the
dedicated TikTok channel backend. The export has no processing-fee column. The
callable reports positive installment discrepancies in the result, excludes
buyer-paid shipping under FOB, and records the discounted goods subtotal as the
sale and approved payment. The import deadline is 16:00 São Paulo time on the
import date.

## Future seller API

TikTok documents order list, order detail and status webhooks in its
[Orders API overview](https://partner.tiktokshop.com/docv2/page/order-api-overview).
For Brazil it also documents [invoice upload](https://partner.tiktokshop.com/docv2/page/upload-invoice),
invoice-status notifications and package shipping documents in its
[BR fulfillment workflow](https://partner.tiktokshop.com/docv2/page/br-market-updated-api-workflow-to-support-order-invoice-and-warehouse).
The CSV flow uses the [manual Seller Center steps](https://seller-br.tiktok.com/university/essay?knowledge_id=2949477875877649)
for invoice upload and label printing.
