# Kết quả kiểm thử

Xem [đợt đo lại với gom lô D1 trên Workerd và Cloudflare Free](d1-batching.md) để biết kết quả mới nhất.

## Sau review ngày 12/12/2026

Mã được đo là `c69a9b8`. Máy chủ Node gom lệnh ghi theo từng SQLite trong cửa sổ 12 ms. Mỗi giao dịch giữ `synchronous=FULL` và chỉ trả xác nhận sau `COMMIT`. Kịch bản dồn gắt lên lịch 4.000 lượt trong 8 giây cuối và kiểm tra thời điểm bấm thực tế. Trang thật và bài đo chính dùng chung logic gửi lại.

| Phiên | Kịch bản Node local | p95 mở đề | p95 xác nhận | Xác nhận ≤ 2 giây | Đỉnh POST/giây |
| ---: | --- | ---: | ---: | ---: | ---: |
| 300 | Rải rác | 70,03 ms | 38,77 ms | 300/300 | 23 |
| 300 | Dồn đều | 32,84 ms | 53,46 ms | 300/300 | 89 |
| 1.000 | Rải rác | 34,44 ms | 38,41 ms | 1.000/1.000 | 23 |
| 1.000 | Dồn đều | 33,41 ms | 53,16 ms | 1.000/1.000 | 89 |
| 5.000 | Rải rác | 34,57 ms | 38,48 ms | 5.000/5.000 | 23 |
| 5.000 | Dồn đều | 34,96 ms | 68,03 ms | 5.000/5.000 | 89 |
| 5.000 | 80% trong 8 giây cuối | 34,58 ms | 51,02 ms | 5.000/5.000 | 520 |

Ca dồn gắt ghi nhận đủ 5.000 phiên lúc 07:58:06,397, trước lượt nộp đầu lúc 07:58:07,405 (giờ Việt Nam). Cả 4.000 lượt dự kiến dồn vào 8 giây cuối đều bấm nộp trong khoảng đó. Cả bảy ca đều có 0 lỗi ngoài chủ đích, 0 bài mất, 0 bài trùng và 0 sai khác giữa kỳ vọng, DB và CSV. Ca 5.000 nào cũng phục hồi đúng mã xác nhận của cả 50 lượt bị cắt phản hồi sau khi lưu. [Số liệu gốc của bộ đo trong repo](measurements-after-review.json).

Reviewer từng ghi nhận 1.986/5.000 lượt trong 2 giây, 1.398 bài thiếu trong DB ở một ca dồn gắt trên `81240ee`. Chạy lại bộ đo độc lập của reviewer trên `c69a9b8` với 128 kết nối dùng chung, nhịp nộp ngẫu nhiên và khoảng 80% lượt trong 8 giây cuối cho kết quả 5.000/5.000 lượt trong 2 giây, p95 từ giờ dự kiến gửi là 66,08 ms. Đối soát toàn bộ có 0 bài mất, 0 bài trùng và 0 sai khác. Bộ đo độc lập dùng tập đáp án riêng và mô phỏng mất phản hồi bằng cách bỏ qua phản hồi thành công đầu tiên. [Số liệu Node](review-node-spike.json) · [Số liệu Workerd](review-workerd-spike.json).

- `npm test` đạt 3/3. Chrome kiểm tra hai tab cùng giữ đáp án, xử lý Tab, mở lại bài sau lỗi 400 do ứng dụng trả, tự gửi lại sau khi phản hồi bị cắt và tải CSV. Luồng chạy được khi mô phỏng trình duyệt thiếu `AbortSignal.timeout`. Chưa thử lại trên iPhone hoặc Android thật.
- Dừng cưỡng bức một tiến trình Node đang nhận 300 lượt. SQLite lưu đúng mã xác nhận của toàn bộ 114 lượt phía máy đo đã nhận phản hồi trước hoặc trong lúc tiến trình dừng.
- Wrangler đóng gói được 5 binding. Kiểm tra chức năng trên Workerd local với 5 D1 gồm ghi, gửi lại cùng xác nhận, từ chối chuỗi có Tab và xuất CSV.
- Bộ đo độc lập cũng chạy kịch bản dồn gắt với cùng 128 kết nối trên Workerd local và 5 D1 giả lập. Lượt đầu chạy đồng thời với bộ đo Node trên cùng máy, có 1.236/5.000 lượt được xác nhận trong 2 giây và p95 từ giờ dự kiến gửi là 22,03 giây. Lần chạy riêng với năm DB mới và giảm mức ghi nhật ký vẫn chỉ đạt 1.279/5.000 lượt trong 2 giây, p95 23,38 giây, với đỉnh 3.215 lượt chưa hoàn tất. Cả hai lần cuối cùng đều lưu đủ 5.000 bài, không trùng và không sai khác với CSV. Phép đo cho thấy hàng đợi tăng trên đường Workerd local; cần thêm số đo để tách độ trễ của trình chạy giả lập và phần ghi D1. [Đối chứng Workerd chạy riêng](review-workerd-spike-isolated.json).
- Bản Cloudflare preview ngày 11/12 đã hết hạn. Vẫn cần tài khoản Workers Free có quyền triển khai và 5 D1 riêng để chạy đo qua internet. Số liệu local không xác nhận độ trễ hay CPU của Cloudflare.

## Đợt kiểm thử đầu ngày 11/12/2026

### Tải làm bài trên máy local

Windows, Intel Core i9-8950HK, 12 luồng, RAM 16 GB, Node.js 24.20.0. Trình sinh tải và máy chủ chạy ở hai tiến trình trên cùng máy, dùng HTTP loopback và 5 SQLite với WAL, `synchronous=FULL`. Mỗi phiên mô phỏng một mã, tải 5 tài nguyên của màn hình làm bài, điền cả hai dạng câu, sửa đáp án và giữ bản nháp trong bộ nhớ của phiên. Chrome được dùng riêng để kiểm tra giao diện và lưu bản nháp thật trong trình duyệt.

| Phiên đã hoạt động trước lượt nộp đầu | Cách nộp | p95 mở đề | p95 từ nộp đến xác nhận | Xác nhận ≤ 2 giây | Lỗi mở đề / lỗi nộp ngoài chủ đích | Bài trong DB và CSV |
| ---: | --- | ---: | ---: | ---: | ---: | ---: |
| 300 | Rải rác | 76,31 ms | 24,55 ms | 300/300 | 0 / 0 | 300 |
| 300 | Dồn | 30,43 ms | 23,55 ms | 300/300 | 0 / 0 | 300 |
| 1.000 | Rải rác | 29,11 ms | 25,12 ms | 1.000/1.000 | 0 / 0 | 1.000 |
| 1.000 | Dồn | 31,28 ms | 23,35 ms | 1.000/1.000 | 0 / 0 | 1.000 |
| 5.000 | Rải rác | 34,80 ms | 26,40 ms | 5.000/5.000 | 0 / 0 | 5.000 |
| 5.000 | Dồn phút cuối | 34,50 ms | 245,66 ms | 5.000/5.000 | 0 / 0 | 5.000 |

- **Rải rác 5.000 phiên.** Đủ 5.000 phiên lúc 19:01:18,193 (giờ Việt Nam). Lượt nộp bắt đầu lúc 19:01:19,207 và kéo dài 239,94 giây. Đỉnh 23 POST/giây.
- **Dồn phút cuối 5.000 phiên.** Đủ 5.000 phiên lúc 19:05:45,783. Lượt nộp bắt đầu lúc 19:05:46,799 và kéo dài 57,98 giây. Đỉnh 89 POST/giây. Tất cả lượt nộp bắt đầu trong cửa sổ 60 giây.
- **Mất phản hồi sau khi lưu.** Mỗi ca ngắt kết nối có chủ đích ở 1% số phiên sau khi máy chủ đã ghi, rồi gửi lại cách ít nhất 150 ms. Ở mỗi ca 5.000, 50 trên 5.050 POST mất phản hồi có chủ đích (0,99%) và cả 50 nhận đúng mã xác nhận gốc khi thử lại. p95 nộp tính cả thời gian chờ và gửi lại. Tỷ lệ lỗi cuối cùng là 0% ở cả sáu ca.
- **Đối soát.** So sánh từng bản ghi SQLite và CSV với mã học sinh, mã lượt, đáp án cuối, điểm kỳ vọng, mã xác nhận và thời gian nộp. Cả hai ca 5.000 đều có **0 mất, 0 trùng, 0 sai khác**. Mỗi ca dùng 25.000 GET tĩnh, 5.050 POST và 40 request xuất CSV. Tổng dung lượng 5 tệp dữ liệu sau checkpoint là 1.077.248 byte, CSV là 814.382 byte.

p95 mở đề đo từ lần tải trang đến khi phiên nhận và đọc xong đề. Số liệu loopback phản ánh tải ứng dụng và SQLite trên cấu hình trên; độ trễ qua internet và giới hạn CPU của Cloudflare cần đo tại đó. Xem [số liệu JSON](measurements.json).

### Kiểm tra chức năng

- `npm test` qua các ca từ chối đầu vào sai, CSV yêu cầu mã quản lý, mất phản hồi sau khi lưu, hai lần gửi lại đồng thời, xung đột mã học sinh và đối soát điểm/CSV.
- Chrome tại 360, 768 và 1.280 px. Đã mở đề, chọn và đổi đáp án, điền ngắn, tải lại giữ bản nháp, mất phản hồi rồi tải lại và gửi lại. Màn hình chỉ hiện “Đã nhận bài” sau khi nhận đúng mã xác nhận. Đã thử sai mã quản lý và tải được CSV đúng.
- Wrangler 4.173.1 đóng gói được bản Worker 5 D1. Đã thử một lượt nộp, gửi lại nhận cùng xác nhận và đối chiếu điểm qua CSV với Workerd và D1 giả lập chạy local.

### Hosting miễn phí

Bản xem thử tạm thời trên Cloudflare dùng một D1 theo hạn mức tài khoản preview. Các yêu cầu HTTP tự động từ môi trường đo gặp bước xác minh Cloudflare. Chưa có phép đo tải trực tuyến cho bản 5 D1. Kết luận đạt mốc 5.000 phiên và p95 ≤ 2 giây áp dụng cho môi trường local ở trên. [Hạn mức tài khoản preview](https://developers.cloudflare.com/workers/platform/claim-deployments/#supported-resources).
