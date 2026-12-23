# Tết Vui

Sảnh trò chơi ngày Tết, giao diện tiếng Việt, gồm Tiến lên, Xì dách, Bầu cua, Lô tô và Ma sói. Tài khoản, hồ sơ và phòng chơi được lưu trên máy chủ; các phòng đồng bộ tự động giữa người chơi.

Giao diện dùng Web Audio để phát hiệu ứng âm thanh sau khi người chơi bật nút âm thanh. Hình lá bài thật được tải từ Deck of Cards API (`deckofcardsapi.com`), vì vậy hình bài cần kết nối internet; các nét trang trí còn lại được vẽ trực tiếp bằng CSS.

Trong phòng chơi có thể mở bàn ở chế độ toàn màn hình. Khi chuyển ứng dụng/tab nền, người chơi được giữ ghế trong tối đa 1 phút; quay lại sớm sẽ tiếp tục, còn quá 1 phút thì phiên tự đăng xuất và người chơi rời phòng. Chủ phòng được chuyển cho người còn lại; phòng tự xóa khi không còn người chơi.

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

## Public web bằng GitHub Pages + Supabase

Frontend được publish từ thư mục `public` bằng GitHub Actions. Địa chỉ dự kiến:

```text
https://wutheringwavelongs-cell.github.io/tet-vui-games/
```

### Cấu hình Supabase

1. Trong **Authentication → Providers → Email**, bật Email provider. Tài khoản mới được tạo bởi Edge Function với email nội bộ đã xác nhận; người chơi không cần email thật.
2. Mở **SQL Editor** trong Supabase, chạy toàn bộ nội dung `supabase/migrations/202612230001_tet_vui.sql`.
3. Deploy Edge Function từ thư mục repository:

   ```sh
   supabase login
   supabase link --project-ref uafvjxlkpzcgqneqtdcy
   supabase functions deploy api
   ```

4. Trong **Edge Functions → Secrets**, đặt `SUPABASE_SERVICE_ROLE_KEY` bằng **legacy `service_role` JWT key** trong Supabase API settings (không dùng publishable key), và đặt `PAGES_ORIGIN` thành `https://wutheringwavelongs-cell.github.io`. Chỉ Edge Function được giữ service-role key; không đưa key đó vào `public/config.js`, chat hoặc GitHub.
5. Tạo tài khoản đầu tiên trên website. Để cấp quyền quản trị, chạy trong SQL Editor:

   ```sql
   update public.game_profiles
   set role = 'admin'
   where username = 'TEN_TAI_KHOAN_QUAN_TRI';
   ```

`public/config.js` chứa Project URL và publishable key; đây là cấu hình công khai dùng trong trình duyệt, không phải service-role key.

Đăng ký được thực hiện qua Edge Function để tránh giới hạn gửi email/đăng ký của luồng signup thông thường. Giới hạn bảo vệ đăng nhập của Supabase vẫn được áp dụng.

Để cài bảng dữ liệu mà không cần chạy SQL thủ công, mở **Actions → Set up Supabase database → Run workflow**. Workflow sử dụng `SUPABASE_ACCESS_TOKEN` đã lưu trong GitHub Secrets để áp dụng migration tạo `game_profiles` và `game_state`.

#### Triển khai Edge Function từ GitHub trên điện thoại

1. Trong Supabase, mở **Account → Access Tokens** và tạo personal access token.
2. Trong GitHub repository, mở **Settings → Secrets and variables → Actions → New repository secret**. Đặt tên `SUPABASE_ACCESS_TOKEN`, dán token vào giá trị rồi lưu. Không gửi token qua chat.
3. Mở **Actions → Deploy Supabase API → Run workflow**. Những lần sửa tiếp theo trong `supabase/functions/api/` sẽ tự chạy workflow này.

### Bật GitHub Pages

Trong repository, mở **Settings → Pages**, chọn **GitHub Actions** làm Build and deployment source. Workflow `.github/workflows/deploy-pages.yml` sẽ deploy thư mục `public` khi có thay đổi trên nhánh `main`. Với GitHub Free, repository thường cần đặt ở chế độ Public để website Pages truy cập công khai.

Sau khi deploy thành công, mở URL Pages ở trên và chia sẻ với người chơi. Tài khoản, xu và phòng được lưu trong Supabase; máy chủ JSON cục bộ chỉ dùng cho chạy thử bằng `npm start`.
