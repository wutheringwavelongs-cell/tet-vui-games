# Tết Vui

Sảnh trò chơi ngày Tết, giao diện tiếng Việt, gồm Tiến lên, Xì dách, Bầu cua, Lô tô và Ma sói. Tài khoản, hồ sơ và phòng chơi được lưu trên máy chủ; các phòng đồng bộ tự động giữa người chơi.

## Chạy ứng dụng

Cần Node.js 20 trở lên, không cần cài thêm gói:

```sh
npm start
```

Mở [http://localhost:3000](http://localhost:3000). Đặt `PORT` để dùng cổng khác. Dữ liệu được lưu trong `data/store.json`; sao lưu tệp này để giữ tài khoản và xu.

## Quản trị

Tạo tài khoản quản trị đầu tiên bằng biến môi trường `ADMIN_USERNAME` và `ADMIN_PASSWORD` khi chạy máy chủ. Mật khẩu quản trị cần tối thiểu 12 ký tự. Ví dụ:

```sh
ADMIN_USERNAME=quantri ADMIN_PASSWORD='mat-khau-rieng-dai-hon-12-ky-tu' npm start
```

Sau khi đăng nhập tài khoản quản trị, mở **Quản trị** để chỉnh tên, cộng/trừ hoặc đặt số dư xu, và xoá tài khoản.

## Trò chơi và phòng

- Tiến lên hỗ trợ 2–4 người, chia bài và đánh/bỏ lượt theo vòng.
- Xì dách hỗ trợ 2–7 người, rút/dằn bài; người vào giữa ván chờ ván kế.
- Bầu cua hỗ trợ 2–12 người, chọn cửa và chủ bàn lắc.
- Lô tô hỗ trợ 2–20 người với vé 15 số, chủ bàn gọi số; người vào giữa ván chờ ván kế.
- Ma sói hỗ trợ 6–16 người, chia vai bí mật và bỏ phiếu.

Mỗi phòng được đồng bộ qua máy chủ; người chơi có thể mở ứng dụng trên các thiết bị khác nhau và cùng vào bằng địa chỉ máy chủ.

## Lưu ý triển khai

Máy chủ mẫu dùng HTTP và lưu JSON cục bộ. Khi đưa lên internet, hãy đặt sau HTTPS/reverse proxy, cấu hình `NODE_ENV=production`, sao lưu dữ liệu và bảo vệ thông tin bootstrap quản trị.
