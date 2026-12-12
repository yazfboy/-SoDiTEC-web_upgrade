# Đo tải gom lô D1 ngày 12/12/2026

## Hậu kiểm theo review

Reviewer chạy lại trên Workerd local với năm D1 giả lập và tập dữ liệu riêng. Ca có đủ 5.000 phiên, đúng 4.000 lượt nộp trong 8 giây cuối và lưu đủ 5.000 bài khớp DB và CSV. p95 nộp **9,97 giây**, **1.504/5.000** lượt nhận xác nhận trong 2 giây và có 187 lượt gửi bị timeout ngoài chủ đích. Trạng thái Workerd local là **Chưa đạt** ngưỡng 95% trong 2 giây. [Kết quả chạy lại của reviewer](d1-workerd-review.json).

Các p95 trong Worker, trong lệnh gọi D1 và ở máy đo dùng các tập mẫu khác nhau. Khi máy đo bị timeout, header đo lô có thể không tới máy đo dù D1 đã ghi bài. Vì vậy, dùng đối soát D1/CSV để xác định số bài đã lưu. Phép thử bỏ phần ghi cho thấy có độ trễ đáng kể trên đường HTTP và RPC local, nhưng các số p95 không cho biết chính xác tỷ phần độ trễ của từng đoạn.

Hai chỉnh sửa xử lý lỗi sau review gồm trả 503 để trình duyệt thử lại khi D1 chưa trả bản ghi và khôi phục trạng thái vòng gom lô trong `finally`. Test Node đạt 4/4 và test hồi quy Workerd đạt 1/1. [Phản hồi API tra lại cho ca Cloudflare đã công bố](d1-cloudflare-original-evidence.json). Tệp tra lại ghi trạng thái subscription ở thời điểm truy xuất bằng chứng, sau ca đo gốc.

### Ca chạy lại trên Cloudflare Free

Bản chạy lại dùng commit `3919397`, Worker thử có secret riêng và năm D1 review đã chuẩn bị sẵn. Năm D1 của ca đã công bố vẫn có đủ 5.000 bản ghi. Worker replay phục vụ 100% lưu lượng bằng phiên bản `fc5b2df2-e7ff-496f-9750-166962373ebb` trước và sau ca. Người thực hiện bản sửa chạy ca này sau khi nhận review.

| Chỉ số | Cloudflare Free, điểm HKG |
| --- | ---: |
| Phiên mở đề trước lượt nộp đầu | 5.000/5.000 |
| Lượt nộp trong phút cuối / trong 8 giây cuối | 5.000 / 4.000 |
| p95 mở đề | 204,78 ms |
| p95 xác nhận nộp | **188,96 ms** |
| Xác nhận trong 2 giây | **5.000/5.000** |
| Lỗi ngoài chủ đích | 0 |
| Bài khớp DB và CSV | 5.000/5.000 |
| Mất phản hồi có chủ đích, nhận lại đúng mã | 50/50 |

D1 ghi đúng 5.000 dòng, với 0 bài mất, 0 bài trùng và 0 sai khác. Báo cáo lưu bằng chứng deployment và 0 subscription trước và sau ca. Workers Analytics trả 5.090 invocation, 0 lỗi thực thi và CPU p99 **3,335 ms**. Truy vấn Analytics bổ sung kéo dài thêm 90 giây sau khi đối soát để thu các mẫu về muộn. Ảnh chụp đầu còn thiếu mẫu được giữ nguyên trong báo cáo thô. [Báo cáo replay](d1-cloudflare-replay.json) · [Phản hồi Analytics đầy đủ](d1-cloudflare-replay-analytics.json).

p95 188,96 ms thuộc lượt chạy này. Lượt cũ đi qua điểm SIN và có điều kiện mạng khác. Báo cáo lưu riêng kết quả của hai ca.

## Chẩn đoán

- Bản ghi từng bài trên Workerd local phải gửi một lượt I/O D1 cho mỗi bài mới. D1 xử lý truy vấn tuần tự trong mỗi cơ sở dữ liệu. Đợt review chạy riêng trước khi sửa chỉ xác nhận 1.279/5.000 lượt trong 2 giây, p95 23,38 giây, dù cuối cùng DB và CSV đủ bài. [Số liệu trước khi sửa](review-workerd-spike-isolated.json) · [Giới hạn thông lượng D1](https://developers.cloudflare.com/d1/platform/limits/#how-many-simultaneous-requests-can-a-single-d1-database-handle).
- Bản gom lô đầu thử với bộ đo độc lập trên Workerd local lưu đủ 5.000 bài, p95 6,41 giây và 2.320 lượt đạt 2 giây. Sau đó, một phép đo chẩn đoán riêng giữ đường vào Worker, chấm điểm và RPC qua Durable Object nhưng bỏ phần ghi. Với 4.000 lượt trên loopback trong 8 giây, 2.887 lượt hoàn tất trong 2 giây và p95 là 2,98 giây. Vì đường chạy local đã vượt 2 giây khi bỏ cơ sở dữ liệu, chi phí của đường HTTP và RPC trên bộ giả lập góp phần vào kết quả. Phép đo chẩn đoán này chỉ đo thời gian xử lý, không xác nhận độ bền. [Số liệu chẩn đoán](d1-workerd-transport.json).
- Trên Cloudflare, lượt dùng chung kết nối HTTP/2 cho tải đề và nộp bị đứt trước khi tới Worker. D1 có 1.656 bài và Analytics chỉ thấy khoảng 1.655 invocation trong cửa sổ truy vấn, với 0 lỗi thực thi. Khi tách nhóm kết nối tải đề và nộp, ca 5.000 đủ bài và khớp CSV. Worker CPU p99 là 3,085 ms và p95 một lượt gọi D1 là 73 ms. p95 xác nhận đầu cuối lúc đó vẫn là 2,47 giây, nên vòng cuối đo thêm thời gian xử lý bên trong Worker.

## Bản sửa

Một Durable Object gom yêu cầu cho mỗi D1. Object chờ tối đa 100 ms trước khi gửi lô đầu, xử lý mỗi lô tối đa 96 bài và trả 503 cho yêu cầu mới nếu hàng đợi của shard đã đầy. SQL dùng một lệnh chèn nhiều dòng và `RETURNING` để lấy ngay biên nhận của bài mới. Các mã đã có bài được truy vấn lại khi cần. Trình duyệt dùng lại cùng mã lượt khi gửi lại. Worker trả xác nhận sau khi D1 đã hoàn tất ghi.

Kiểm thử theo thứ tự mở đủ 5.000 phiên, sau đó nộp 1.000 lượt trong 52 giây đầu và 4.000 lượt trong 8 giây cuối. Mỗi phiên tải đề, trả lời cả hai dạng câu, đổi đáp án và gửi một mã riêng. Bộ đo so sánh từng bài với DB và CSV. Với Workerd và Cloudflare, bộ đo giả lập 50 lần mất phản hồi bằng cách bỏ biên nhận sau khi đã nhận được phản hồi xác nhận từ máy chủ.

## Kết quả 5.000 phiên

| Môi trường và bản đo | p95 mở đề | p95 xác nhận | Trong 2 giây | Bài trong DB / CSV |
| --- | ---: | ---: | ---: | ---: |
| Workerd local, ghi từng lượt trước khi sửa | 23,76 giây | 23,38 giây | 1.279/5.000 | 5.000 / 5.000 |
| Workerd local, bản cuối và bộ đo trong repo | 152,02 ms | 20,09 giây | 1.491/5.000 | 4.992 / 4.992 |
| Workerd local, bản cuối chạy riêng với bộ đo độc lập | 28,96 giây | **7,06 giây** | **2.043/5.000** | **5.000 / 5.000** |
| Cloudflare Free, lô chèn và đọc lại toàn bộ | 28,89 giây | 2,47 giây | 2.796/5.000 | 5.000 / 5.000 |
| Cloudflare Free, bản cuối dùng `RETURNING` | 7,39 giây | **998,79 ms** | **4.998/5.000 (99,96%)** | **5.000 / 5.000** |

Giá trị p95 trước khi sửa trên Workerd lấy từ thời điểm nộp dự kiến trong bộ đo độc lập. Các dòng khác đo từ thời điểm phiên bắt đầu nộp đến khi nhận biên nhận. Ca Workerd dùng bộ đo trong repo và ca Cloudflare cuối có thời gian chạy trùng nhau trên cùng máy Windows. Ca Workerd đó có 608 lượt chưa nhận xác nhận, trong đó tám mã thiếu bản ghi ở DB. Phép đối chứng Workerd chạy riêng dùng lại bộ đo độc lập của reviewer với 128 kết nối và nhịp nộp ngẫu nhiên, khoảng 80% lượt trong 8 giây cuối. Ca chạy riêng đủ 5.000 bài và 50 lượt mất phản hồi đều nhận lại đúng biên nhận; p95 vẫn trên 2 giây. [Báo cáo Workerd của bộ đo trong repo](d1-workerd-final.json) · [Báo cáo đối chứng chạy riêng](d1-workerd-isolated.json).

Ca Cloudflare đo commit `8cae64f`, bản triển khai `56864c30-3867-46d8-9ca0-43c93035f005`. Đủ 5.000 phiên lúc 09:12:16,269, trước lượt nộp đầu lúc 09:12:27,477 (giờ Việt Nam), qua điểm Cloudflare SIN. Có đúng 4.000 lượt nộp trong 8 giây cuối, đỉnh 534 POST/giây. D1 và CSV có 0 bài mất, 0 bài trùng, 0 sai khác. Cả 50 lần giả lập mất phản hồi đều nhận lại cùng mã. Phép đo ghi nhận 50 lỗi có chủ đích và 0 lỗi ngoài chủ đích.

Trong ca Cloudflare cuối, p95 xử lý bên trong Worker là 205 ms, p95 một lượt gọi D1 là 74 ms và p95 đầu cuối là 998,79 ms. Số đo bên trong Worker loại thời gian truyền qua mạng và chờ kết nối tại máy đo. Lượt đo cuối vừa rút gọn SQL vừa tăng nhóm kết nối HTTPS đã làm nóng cho giai đoạn nộp, nên chênh lệch p95 gồm ảnh hưởng của cả hai thay đổi. [Báo cáo Cloudflare](d1-cloudflare-final.json).

`npm test` đạt 3/3 và `npm run test:workerd` đạt ca hồi quy ghi theo lô, gửi lại, xung đột và đối soát CSV.

## Đối chiếu chi phí

Lượt Cloudflare đạt mục tiêu dùng 5.050 POST, 40 lượt xuất CSV và 25.192 lượt tải tài nguyên tĩnh kể cả làm nóng kết nối. Bộ đo quan sát được 1.740 lượt gọi D1 trên đường nộp, 15.251 dòng đọc và 5.000 dòng ghi. Các API độc lập dùng để đối soát đọc thêm 5.000 dòng, và xuất CSV đọc khoảng 5.035 dòng. Kích thước năm DB là 1.122.304 byte. Tài khoản vẫn không có subscription tính phí sau phép đo. Hạn mức tham chiếu có trong [README](../README.md).

Cloudflare Analytics ghi nhận khoảng 5.081 lượt gọi Worker trong khoảng đo từ lượt nộp đầu tới khi xuất xong CSV, CPU p99 **3,336 ms**, 0 lỗi thực thi. Bộ đo không gặp phản hồi báo quá hạn mức. [Cách đọc Workers Analytics](https://developers.cloudflare.com/analytics/graphql-api/tutorials/querying-workers-metrics/).
