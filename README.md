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

## Kiến trúc và hạn mức 0 đồng

- Cloudflare Workers Static Assets trả HTML, CSS, JavaScript và đề công khai. Chọn, điền, chuyển câu và lưu nháp chạy trên thiết bị. Worker chỉ xử lý nộp bài và xuất CSV trong luồng chính. Đáp án đúng nằm trong mã Worker; trình duyệt chỉ nhận mã xác nhận.
- Mã học sinh được phân đều vào 5 D1 theo phần dư của số thứ tự. Mỗi DB có 1.000 mã. Khóa chính là mã học sinh trong từng DB. Lệnh chèn nguyên tử lưu điểm, đáp án và mã xác nhận cùng một bản ghi. Lượt gửi lại trùng mã lượt và đáp án đọc lại xác nhận đã lưu. Lượt khác dùng cùng mã học sinh nhận lỗi xung đột.
- Trang quản lý dùng bí mật `ADMIN_TOKEN` và xuất từng trang 125 bài để giới hạn lượng dữ liệu cần xử lý trong mỗi lần gọi Worker. Trình duyệt ghép thành một CSV UTF-8 có BOM. Giá trị bắt đầu bằng ký tự công thức hoặc dấu nháy đơn được thêm một dấu nháy đơn để bảng tính đọc an toàn.

### Dự trù cho một ca 5.000 mã

Giả định mỗi học sinh mở đề mới một lần, 50 lượt gửi lại sau khi bài đã lưu và quản lý tải CSV một lần cuối ca. Lượt tải lại với bộ nhớ đệm lạnh sẽ thêm tối đa 5 lượt đọc tệp tĩnh mỗi thiết bị.

| Tài nguyên | Ca 5.000 học sinh | Cloudflare Free |
| --- | ---: | --- |
| Tệp tĩnh | 25.000 GET cho 5 tệp mỗi học sinh; 4 GET cho trang quản lý | Miễn phí, không giới hạn số lượt |
| Worker | 5.000 POST + 50 gửi lại + 40 trang CSV = **5.090 request** | 100.000 request/ngày, 10 ms CPU mỗi lần gọi |
| Ghi bản nháp | **0** request và **0** ghi D1 | Lưu trong trình duyệt |
| Ghi D1 | **5.000** dòng bài mới; lần gửi lại cùng lượt thực hiện chèn có điều kiện, giữ nguyên bản ghi | 100.000 dòng ghi/ngày; bảng dùng khóa chính làm cấu trúc lưu trữ, không có chỉ mục phụ |
| Đọc D1 | 5.035 dòng từ xuất CSV kể cả phần đọc trước. Dự trù khoảng 10.200 dòng nếu tính thêm một tra cứu cho từng lần chèn và lần đọc xác nhận khi gửi lại | 5.000.000 dòng đọc/ngày |
| Dung lượng D1 | Tầm **40 MiB tổng** dự trù với đáp án tối đa và khoảng trống cho SQLite, khoảng 8 MiB/DB. Dung lượng đối chiếu riêng với dữ liệu demo có trong bảng đo | 500 MB/DB và 5 GB tổng |
| Số cơ sở dữ liệu | **5** | 10 DB/tài khoản |

Hạn mức đối chiếu ngày 11/12/2026; các hạn mức ngày dùng chung trong tài khoản. Khi dùng hết hạn mức Free, dịch vụ từ chối yêu cầu. Các truy vấn D1 trong cùng một DB chạy tuần tự, nên hạn mức lưu lượng theo ngày chưa đủ để xác định p95. Ở cửa sổ 58 giây, mức trung bình khoảng 86 POST đầu tiên/giây, tức khoảng 17 POST/giây mỗi DB. [Workers Limits](https://developers.cloudflare.com/workers/platform/limits/) · [Static Assets Billing](https://developers.cloudflare.com/workers/static-assets/billing-and-limitations/) · [D1 Pricing](https://developers.cloudflare.com/d1/platform/pricing/) · [D1 Limits](https://developers.cloudflare.com/d1/platform/limits/).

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
