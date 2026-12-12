# Phòng thi SoDiTEC

Demo làm bài tiếng Việt cho CLB SoDiTEC. Đề mẫu có 5 câu, gồm 3 câu trắc nghiệm và 2 câu điền ngắn. Dùng dải mã học sinh giả `SDT-00001` đến `SDT-05000`, mỗi mã có một bài nộp. Mã học sinh và đáp án mẫu đều công khai trong repo. Một ca thi thật cần bộ đề riêng, mã dự thi bí mật và giờ thi do máy chủ kiểm soát.

## Chạy demo

Cần Node.js 24 trở lên. Môi trường local dùng SQLite tích hợp trong Node.js và chạy trực tiếp từ repo.

```bash
npm start
```

1. Mở [phòng thi local](http://127.0.0.1:8787/), nhập `SDT-00001`, chọn đáp án, chuyển câu và tải lại trang để kiểm tra bản nháp. Khi nộp, lưu mã xác nhận trên màn hình.
2. Mở [quản lý bài nộp](http://127.0.0.1:8787/admin.html), dùng mã quản lý local mặc định `soditec-local` rồi tải CSV. Có thể đặt biến môi trường `ADMIN_TOKEN` để đổi mã local.
3. Chọn mã học sinh khác để làm lại demo sau khi một mã đã nộp. Để mở ca mới, dùng thư mục `SODITEC_DATA_DIR` mới (hoặc bộ D1 mới khi triển khai), đổi `id` trong `public/exam.json` rồi khởi động hoặc triển khai lại. Mã đề mới giúp trình duyệt mở bản nháp mới trên thiết bị đã dùng ở ca trước.

Bản nháp được lưu theo từng câu, theo mã đề và mã học sinh. Hai tab cùng mã dùng chung đáp án đã lưu. Khi học sinh xác nhận nộp, trình duyệt khóa một bản đáp án. Với lỗi mạng, HTTP 429 hoặc 5xx, ứng dụng thử lại tối đa hai lần với thời gian chờ tăng dần. Nút **Gửi lại bài** vẫn dùng được nếu chưa có xác nhận hoặc nếu tải lại trang giữa chừng. Sau khi lưu thành công, máy chủ trả mã xác nhận và thời gian nộp. Bản CSV gồm mã học sinh, mã lượt, thời gian nộp UTC, mã xác nhận, từng câu trả lời và điểm. Xuất CSV sau khi kết thúc ca để có đủ bài ở tất cả các trang dữ liệu.

## Kiểm thử lại

```bash
npm test
npm run test:load
```

Bài đo tải tạo tiến trình máy chủ và DB tạm riêng trên loopback cho từng kịch bản. Chạy theo thứ tự 300, 1.000 rồi 5.000 phiên. Mức 5.000 có thêm kịch bản 80% lượt nộp dồn trong 8 giây cuối. Dùng `npm run test:load -- --spike-only` để chạy riêng kịch bản này. Báo cáo `load-results.json` có mã commit và cờ cho biết workspace có thay đổi; chỉ định đường dẫn khác với `npm run test:load -- duong-dan.json`. Bộ test trả mã thoát khác 0 nếu các điều kiện tải, xác nhận hoặc đối soát không đạt. Xem [bảng đo thực tế](docs/results.md) và [số liệu gốc](docs/measurements.json).

Để chạy cùng ca trên Workerd, cài công cụ kiểm thử rồi dùng các lệnh sau. Bài đo dựng đúng năm D1 giả lập trên loopback, cô lập schema theo lần chạy, và đối soát từng D1 qua Wrangler. Đổi `--workerd` thành `--workerd-direct` để đo đường ghi từng bài trước khi có gom lô.

```bash
npm ci
npm run test:workerd
npm run test:load -- --workerd --spike-only
```

## Kiến trúc và hạn mức 0 đồng

- Cloudflare Workers Static Assets trả HTML, CSS, JavaScript và đề công khai. Chọn, điền, chuyển câu và lưu nháp chạy trên thiết bị. Worker chỉ xử lý nộp bài và xuất CSV trong luồng chính. Đáp án đúng nằm trong mã Worker; trình duyệt chỉ nhận mã xác nhận.
- Mã học sinh được phân đều vào 5 D1 theo phần dư của số thứ tự. Mỗi DB có 1.000 mã và một Durable Object để gom các lượt đến gần nhau. Mỗi lệnh D1 chèn tối đa 96 bài và trả biên nhận mới. Các mã đã có bài được đọc lại khi cần. Worker chỉ trả “Đã nhận bài” sau khi D1 lưu xong. Khóa chính giữ đúng một bài cho mỗi mã học sinh. Lượt gửi lại trùng mã lượt và đáp án nhận đúng mã xác nhận cũ.
- Trang quản lý dùng bí mật `ADMIN_TOKEN` và xuất từng trang 125 bài để giới hạn lượng dữ liệu cần xử lý trong mỗi lần gọi Worker. Trình duyệt ghép thành một CSV UTF-8 có BOM. Giá trị bắt đầu bằng ký tự công thức hoặc dấu nháy đơn được thêm một dấu nháy đơn để bảng tính đọc an toàn.

### Dự trù cho một ca 5.000 mã

Giả định mỗi học sinh mở đề mới một lần, 50 lượt gửi lại sau khi bài đã lưu và quản lý tải CSV một lần cuối ca. Lượt tải lại với bộ nhớ đệm lạnh sẽ thêm tối đa 5 lượt đọc tệp tĩnh mỗi thiết bị.

| Tài nguyên | Ca 5.000 học sinh | Cloudflare Free |
| --- | ---: | --- |
| Tệp tĩnh | 25.000 GET cho 5 tệp mỗi học sinh; 4 GET cho trang quản lý | Miễn phí, không giới hạn số lượt |
| Worker | 5.000 POST + 50 gửi lại + 40 trang CSV = **5.090 request** | 100.000 request/ngày, 10 ms CPU mỗi lần gọi |
| Durable Objects | **5.050** lượt RPC, mỗi lần nộp hoặc gửi lại dùng một lượt. Dự trù dưới 200 GB-giây với 5 object cho một lượt đo vài phút. Bộ gom chỉ giữ bài chưa ghi trong bộ nhớ, D1 lưu bản chính | 100.000 request/ngày và 13.000 GB-giây/ngày |
| Ghi bản nháp | **0** request và **0** ghi D1 | Lưu trong trình duyệt |
| Ghi D1 | **5.000** dòng bài mới; lần gửi lại cùng lượt thực hiện chèn có điều kiện, giữ nguyên bản ghi | 100.000 dòng ghi/ngày; bảng dùng khóa chính làm cấu trúc lưu trữ, không có chỉ mục phụ |
| Đọc D1 | 5.035 dòng từ xuất CSV kể cả phần đọc trước. Dự trù **30.000** dòng cho toàn ca, gồm chèn và đọc lại biên nhận theo lô | 5.000.000 dòng đọc/ngày |
| Dung lượng D1 | Tầm **40 MiB tổng** dự trù với đáp án tối đa và khoảng trống cho SQLite, khoảng 8 MiB/DB. Dung lượng đối chiếu riêng với dữ liệu demo có trong bảng đo | 500 MB/DB và 5 GB tổng |
| Số cơ sở dữ liệu | **5** | 10 DB/tài khoản |

Hạn mức dùng chung trong tài khoản và đặt lại lúc 07:00 giờ Việt Nam. Khi dùng hết hạn mức Free, dịch vụ từ chối yêu cầu. Các truy vấn D1 trong cùng một DB chạy tuần tự. Trong ca dồn gắt 4.000 lượt/8 giây, mỗi D1 nhận trung bình khoảng 100 bài/giây; gom lô giảm số lượt gọi D1 ở thời điểm này. [Workers Limits](https://developers.cloudflare.com/workers/platform/limits/) · [Static Assets Billing](https://developers.cloudflare.com/workers/static-assets/billing-and-limitations/) · [Durable Objects Pricing](https://developers.cloudflare.com/durable-objects/platform/pricing/) · [D1 Pricing](https://developers.cloudflare.com/d1/platform/pricing/) · [D1 Limits](https://developers.cloudflare.com/d1/platform/limits/).

### Triển khai trên tài khoản Workers Free

1. Đăng nhập tài khoản Cloudflare đang dùng **Workers Free** và có ít nhất 5 chỗ trống D1. Wrangler 4.173.1 đã được dùng để kiểm tra đóng gói.
2. Tạo 5 D1 tên `soditec-0` đến `soditec-4` bằng Dashboard hoặc `npx wrangler@4.173.1 d1 create soditec-0` và lặp cho các số còn lại. Sao chép `wrangler.example.jsonc` thành `wrangler.jsonc`, rồi thay mỗi UUID mẫu bằng ID D1 tương ứng. Giữ file cấu hình cụ thể ngoài Git.
3. Chạy lệnh dưới cho từng binding `DB0` đến `DB4`, rồi đặt `ADMIN_TOKEN` bằng một giá trị mạnh, riêng cho tài khoản. Đề đang có một phiên bản và một ca trong mỗi bộ DB; dùng bộ DB riêng cho ca thử tải.

```bash
npx wrangler@4.173.1 d1 migrations apply DB0 --remote
npx wrangler@4.173.1 secret put ADMIN_TOKEN
npx wrangler@4.173.1 deploy
```

4. Mở URL `workers.dev` mà Wrangler in ra. Thử nộp một mã giả, gửi lại cùng lượt và xuất CSV. Đối chiếu chỉ số hàng đọc, hàng ghi và CPU của môi trường triển khai khi đo tải để xác nhận các dự trù trên.

### Đo trên Cloudflare

Dùng một Worker riêng có tên bắt đầu bằng `soditec-load-`, năm DB trống có tên bắt đầu bằng tên Worker và hai secret `ADMIN_TOKEN`, `LOAD_TOKEN`. Đặt `SODITEC_MEASURE=1` trong cấu hình Worker đo để lấy số liệu từng lô. Truyền cấu hình qua `SODITEC_CLOUD_CONFIG`, hai secret qua `SODITEC_ADMIN_TOKEN` và `SODITEC_LOAD_TOKEN`, và thông tin xác thực API qua `CLOUDFLARE_API_TOKEN` trong môi trường máy đo. Bộ đo xác minh tài khoản, URL Worker và các binding với API Cloudflare trước khi chạy, rồi đọc lại D1 để đối soát.

JSON báo cáo lưu phiên bản Worker phục vụ 100% lưu lượng và trạng thái subscription trước và sau ca. Khi có quyền đọc Workers Analytics, báo cáo lưu cả dữ liệu tổng hợp, CPU p99 và trạng thái mẫu. `analyticsStatus: partial` cho biết số mẫu Analytics còn thiếu tại thời điểm truy xuất. `workingTreeChanged` cho biết tệp do Git theo dõi có thay đổi lúc bắt đầu đo.

Nếu dùng một Worker mới với bộ năm D1 thử đã chuẩn bị sẵn, đặt `SODITEC_CLOUD_D1_PREFIX` bằng tiền tố chung của các DB và thêm hậu tố riêng vào tên Worker mới. Điều kiện DB trống và kiểm tra binding vẫn áp dụng.

```bash
npm run test:load -- cloudflare-results.json --cloudflare
```
