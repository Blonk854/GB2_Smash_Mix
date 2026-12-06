from pathlib import Path
from PIL import Image, ImageDraw, ImageFont

out = Path('output')
reference = Image.open(Path.home() / 'Downloads' /
    'Ryu - Street Fighter II_ The World Warrior _ Street Fighter II Turbo_ Hyper Fighting - SNES.png').convert('RGB')
bg = reference.getpixel((711, 224))
ink = '#182831'
font = ImageFont.truetype('C:/Windows/Fonts/segoeuib.ttf', 18)
small = ImageFont.truetype('C:/Windows/Fonts/segoeui.ttf', 15)
panel_w, panel_h = 226, 252
floor, anchor = 236, 75
board = Image.new('RGB', (3 * panel_w, 2 * panel_h + 136), ink)
labels = ImageDraw.Draw(board)
labels.text((14, 6), 'Ryu  /  World Warrior Close Heavy Kick', font=font)
labels.text((14, panel_h + 39), 'Big Soy  /  Gameplay frames', font=font)
frames = []
for i, (left, right, foot, name) in enumerate([
    (711, 771, 753, 'Vertical lift'), (771, 852, 802, 'Descending kick'),
    (852, 906, 886, 'Folded recovery')]):
    ref = reference.crop((left, 224, right, 340))
    # Remove only the sheet label and its shared drop-shadow color.
    if i:
        ImageDraw.Draw(ref).rectangle((max(0, 811-left), 0, ref.width, 19), fill=bg)
    for y in range(ref.height):
        for x in range(ref.width):
            if ref.getpixel((x, y)) == (96, 96, 88):
                ref.putpixel((x, y), bg)
    ryu, soy = [Image.new('RGB', (panel_w, panel_h), bg) for _ in range(2)]
    ryu.paste(ref.resize((ref.width*2, ref.height*2), Image.Resampling.NEAREST),
              (anchor - (foot-left)*2, floor - (335-224)*2))
    pose = Image.open(out / f'close-heavy-kick-baked-{i}.png').resize((252,244), Image.Resampling.LANCZOS)
    soy.paste(pose, (anchor-125, floor-231), pose)
    for panel in (ryu, soy):
        ImageDraw.Draw(panel).line((12, floor+3, panel_w-12, floor+3), fill='#74b5be')
    board.paste(ryu, (i*panel_w, 34))
    board.paste(soy, (i*panel_w, panel_h+67))
    labels.text((14+i*panel_w, panel_h*2+75), name, font=font)
    frame = Image.new('RGB', (panel_w*2, panel_h+70), ink)
    fd = ImageDraw.Draw(frame)
    fd.text((14, 5), 'Ryu', font=font)
    fd.text((14+panel_w, 5), 'Big Soy', font=font)
    frame.paste(ryu, (0, 34))
    frame.paste(soy, (panel_w, 34))
    fd.text((14, panel_h+41), 'Close Heavy Kick  /  ' + name, font=small)
    frames.append(frame)
labels.text((14, panel_h*2+106), 'The preview is slowed for pose review.', font=small, fill='#c3d0d7')
board.save(out / 'big-soy-close-heavy-kick-comparison.png')
gif_path = out / 'big-soy-close-heavy-kick.gif'
durations = [360, 270, 550]
frames[0].save(gif_path, save_all=True, append_images=frames[1:], duration=durations, loop=0, disposal=2)
with Image.open(gif_path) as gif:
    assert gif.n_frames == 3 and gif.info['loop'] == 0
    for i, duration in enumerate(durations):
        gif.seek(i)
        assert gif.info['duration'] == duration
