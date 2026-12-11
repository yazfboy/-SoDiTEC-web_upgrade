# Kết quả kiểm thử ngày 11/12/2026

## Tải làm bài trên máy local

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

## Kiểm tra chức năng

- `npm test` qua các ca từ chối đầu vào sai, CSV yêu cầu mã quản lý, mất phản hồi sau khi lưu, hai lần gửi lại đồng thời, xung đột mã học sinh và đối soát điểm/CSV.
- Chrome tại 360, 768 và 1.280 px. Đã mở đề, chọn và đổi đáp án, điền ngắn, tải lại giữ bản nháp, mất phản hồi rồi tải lại và gửi lại. Màn hình chỉ hiện “Đã nhận bài” sau khi nhận đúng mã xác nhận. Đã thử sai mã quản lý và tải được CSV đúng.
- Wrangler 4.173.1 đóng gói được bản Worker 5 D1. Đã thử một lượt nộp, gửi lại nhận cùng xác nhận và đối chiếu điểm qua CSV với Workerd và D1 giả lập chạy local.

## Hosting miễn phí

Bản xem thử tạm thời trên Cloudflare dùng một D1 theo hạn mức tài khoản preview. Các yêu cầu HTTP tự động từ môi trường đo gặp bước xác minh Cloudflare. Chưa có phép đo tải trực tuyến cho bản 5 D1. Kết luận đạt mốc 5.000 phiên và p95 ≤ 2 giây áp dụng cho môi trường local ở trên. [Hạn mức tài khoản preview](https://developers.cloudflare.com/workers/platform/claim-deployments/#supported-resources).
