# 3D print files

Free enclosures and mounts for self-built FPVGate timers. Every part can be
previewed in 3D and downloaded from **[fpvgate.xyz/print-files.html](https://fpvgate.xyz/print-files.html)**.
Each part has its own deep link, `https://fpvgate.xyz/print-files.html#<part-id>`.

Prebuilt **FPVGate C5MK AIO** and **FPVGate Novacore AIO** gates ship assembled and
do not need these parts.

## Parts by board

This table matches the published manifest (`print-files/parts.json` on the
website).

| Build | Part | Part ID | STL |
| --- | --- | --- | --- |
| **Seeed XIAO ESP32S3 + RX5808** ([wiring](wiring/Seeed-XIAO-ESP32S3.md)) | Outer body | [`xiao-rx5808-outer-body`](https://fpvgate.xyz/print-files.html#xiao-rx5808-outer-body) | `xiao-s3-rx5808/xiao-rx5808-outer-body.stl` |
| | Electronics frame | [`xiao-rx5808-electronics-frame`](https://fpvgate.xyz/print-files.html#xiao-rx5808-electronics-frame) | `xiao-s3-rx5808/xiao-rx5808-electronics-frame.stl` |
| | End cap | [`xiao-rx5808-end-cap`](https://fpvgate.xyz/print-files.html#xiao-rx5808-end-cap) | `xiao-s3-rx5808/xiao-rx5808-end-cap.stl` |
| | LED cover | [`xiao-rx5808-led-cover`](https://fpvgate.xyz/print-files.html#xiao-rx5808-led-cover) | `xiao-s3-rx5808/xiao-rx5808-led-cover.stl` |
| **Seeed XIAO ESP32S3 + Novacore** | Outer body | [`xiao-novacore-outer-body`](https://fpvgate.xyz/print-files.html#xiao-novacore-outer-body) | `xiao-s3-novacore/xiao-novacore-outer-body.stl` |
| | Electronics frame | [`xiao-novacore-electronics-frame`](https://fpvgate.xyz/print-files.html#xiao-novacore-electronics-frame) | `xiao-s3-novacore/xiao-novacore-electronics-frame.stl` |
| | End cap | [`xiao-novacore-end-cap`](https://fpvgate.xyz/print-files.html#xiao-novacore-end-cap) | `xiao-s3-novacore/xiao-novacore-end-cap.stl` |
| | LED cover | [`xiao-novacore-led-cover`](https://fpvgate.xyz/print-files.html#xiao-novacore-led-cover) | `xiao-s3-novacore/xiao-novacore-led-cover.stl` |
| **ESP32-S3-DevKitC-1 + RX5808** ([wiring](wiring/ESP32-S3-DevKitC-1.md)) | Lower body | [`devkitc1-rx5808-body-lower`](https://fpvgate.xyz/print-files.html#devkitc1-rx5808-body-lower) | `devkitc1-rx5808/devkitc1-rx5808-body-lower.stl` |
| | Electronics frame | [`devkitc1-rx5808-electronics-frame`](https://fpvgate.xyz/print-files.html#devkitc1-rx5808-electronics-frame) | `devkitc1-rx5808/devkitc1-rx5808-electronics-frame.stl` |
| | Cover | [`devkitc1-rx5808-cover`](https://fpvgate.xyz/print-files.html#devkitc1-rx5808-cover) | `devkitc1-rx5808/devkitc1-rx5808-cover.stl` |
| | LED lower | [`devkitc1-rx5808-led-lower`](https://fpvgate.xyz/print-files.html#devkitc1-rx5808-led-lower) | `devkitc1-rx5808/devkitc1-rx5808-led-lower.stl` |
| | LED upper | [`devkitc1-rx5808-led-upper`](https://fpvgate.xyz/print-files.html#devkitc1-rx5808-led-upper) | `devkitc1-rx5808/devkitc1-rx5808-led-upper.stl` |

No enclosure is published yet for the Waveshare ESP32-S3-ETH, XIAO S3 + C5,
XIAO S3 Plus, Super Mini, LilyGO T-Energy S3 or Waveshare LCD-2.

## Recommended print settings

The manifest does not yet carry per-part settings, so these are general
recommendations for FPVGate enclosures:

| Setting | Recommendation |
| --- | --- |
| Material | **PETG** for gates that live outdoors (heat, sun, knocks); **PLA** is fine for indoor or bench use |
| LED covers | Translucent/natural PETG or PLA so the LEDs show through |
| Layer height | 0.2 mm |
| Walls / perimeters | 3 or more |
| Infill | 20-30 % (gyroid or grid) |
| Supports | Only where the preview shows overhangs; most parts print without |
| Orientation | Largest flat face on the bed. Bodies print standing on their open end; covers and caps print flat side down |
| Units | Files are millimetres, Z up; the viewer shows each part's size so you can spot a wrong scale |

Keep the receiver antenna outside or behind plastic only: never wrap it in
metal tape, carbon or conductive filament. Leave the USB-C port and the
microSD slot accessible.

## Contributing a part

Website maintainers add a part by placing the STL under `print-files/<build>/`
and adding an entry to `print-files/parts.json` (`id`, `name`, `build`,
`file`; optional `description`, `quantity` and `print` settings). See the
`print-files/README.md` in the website repository.

Related: [Hardware guide](HARDWARE_GUIDE.md), [Wiring diagrams](HARDWARE_GUIDE.md#diy-wiring-diagrams).
