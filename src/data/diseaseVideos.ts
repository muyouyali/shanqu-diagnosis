/**
 * 病害相关视频映射（来源：B 站公开搜索结果，已按标题相关度人工筛选）
 * 优先本作物专属讲解，其次通用病害防治讲解；未收录病害回退显示实拍图 + 搜索跳转
 */
export interface DiseaseVideo {
  bvid: string
  title: string
  author: string
  play: number
  url: string
}

const MAP: Record<string, DiseaseVideo[]> = {
  'tea-blister-blight': [{ bvid: 'BV1Yc411h7bb', title: '【觉茶道】普洱熟茶茶饼的正确解茶方法', author: '茶禅汪云', play: 13670, url: 'https://www.bilibili.com/video/BV1Yc411h7bb' }, { bvid: 'BV1wdoXYvEA6', title: '【吃茶声控】白茶饼！精剪！-吃茶嫣儿', author: '五百雀琳琅', play: 5277, url: 'https://www.bilibili.com/video/BV1wdoXYvEA6' }],
  'tea-anthracnose': [{ bvid: 'BV1Yv411q75U', title: '茶树炭疽病应该如何防治', author: '爱华生态', play: 862, url: 'https://www.bilibili.com/video/BV1Yv411q75U' }],
  'tea-green-leafhopper': [{ bvid: 'BV1mVFyzHEfA', title: '最小的“蝉”——小绿叶蝉', author: '小李的蛮荒日记', play: 6179, url: 'https://www.bilibili.com/video/BV1mVFyzHEfA' }, { bvid: 'BV1LY4y1c78x', title: '窗口采集的叶蝉大合集【包括彩蛋均摄于2022年7月11日凌晨一时左右】', author: '昆虫养殖师', play: 5989, url: 'https://www.bilibili.com/video/BV1LY4y1c78x' }],
  'tea-tea-moth': [{ bvid: 'BV1uy4y1U7JR', title: '寄生蜂在毛毛虫体内产卵繁殖后代，就像恐怖外星生物电影但这是真实的 @柚子木字幕组', author: '柚子木字幕组', play: 146917, url: 'https://www.bilibili.com/video/BV1uy4y1U7JR' }, { bvid: 'BV1eW411q7xh', title: '毛毛虫波罗', author: '小小的三叶草', play: 98427, url: 'https://www.bilibili.com/video/BV1eW411q7xh' }],
  'tm-tuber-rot': [{ bvid: 'BV1VLcmzrEoU', title: '《饥荒荒诞说》盘点块茎树的使用教程', author: '张荒诞', play: 47170, url: 'https://www.bilibili.com/video/BV1VLcmzrEoU' }, { bvid: 'BV1BK411d7NT', title: '流胶病腐烂病标靶兼治，分享药理知识，轻松铲除', author: '种果树的苏老师', play: 23275, url: 'https://www.bilibili.com/video/BV1BK411d7NT' }],
  'tm-black-spot': [{ bvid: 'BV1qE411y7Kd', title: '黑斑病对于月季花，很多花友都束手无策，其实治疗黑斑病还是很简单的，关键是方法', author: '痕玉', play: 43809, url: 'https://www.bilibili.com/video/BV1qE411y7Kd' }, { bvid: 'BV1Kv411J7Ch', title: '月季得了黑斑病不用怕，介绍一款特效药解君愁，亲试特别有效哦', author: '娜家小花园', play: 33681, url: 'https://www.bilibili.com/video/BV1Kv411J7Ch' }],
  'tm-soft-rot': [{ bvid: 'BV1yS4y1F745', title: '蝴蝶兰为什么会得软腐病，生病了该怎么办？', author: '小婵婵婵姐', play: 7493, url: 'https://www.bilibili.com/video/BV1yS4y1F745' }, { bvid: 'BV1qz42127Gy', title: '【蝴蝶兰】高温天，警惕软腐病爆发', author: 'daodao喵', play: 4183, url: 'https://www.bilibili.com/video/BV1qz42127Gy' }],
  'wn-bacterial-blight': [{ bvid: 'BV1qE411y7Kd', title: '黑斑病对于月季花，很多花友都束手无策，其实治疗黑斑病还是很简单的，关键是方法', author: '痕玉', play: 43809, url: 'https://www.bilibili.com/video/BV1qE411y7Kd' }, { bvid: 'BV1Kv411J7Ch', title: '月季得了黑斑病不用怕，介绍一款特效药解君愁，亲试特别有效哦', author: '娜家小花园', play: 33681, url: 'https://www.bilibili.com/video/BV1Kv411J7Ch' }],
  'wn-anthracnose': [{ bvid: 'BV1wRC2B5EWy', title: '【菌魔之祸 No.001 细菌类·炭疽杆菌】百年不死的 “孢子杀手”', author: '喵教授ProfessorMeow', play: 369756, url: 'https://www.bilibili.com/video/BV1wRC2B5EWy' }, { bvid: 'BV1XH4y1c7LE', title: '山东一地发现炭疽病例，5人被隔离治疗！皆为养殖场工作人员', author: '掌闻视讯', play: 224648, url: 'https://www.bilibili.com/video/BV1XH4y1c7LE' }],
  'wn-blight': [{ bvid: 'BV1ajrwYNEfP', title: '【R&amp;B】枯萎病感染者,但你在东方遇见了奇怪的“人类”…', author: '当代撸逊', play: 481609, url: 'https://www.bilibili.com/video/BV1ajrwYNEfP' }, { bvid: 'BV1HyM7zRE8Y', title: '枯萎病马克', author: '哲学的G', play: 342111, url: 'https://www.bilibili.com/video/BV1HyM7zRE8Y' }],
  'wn-moth': [{ bvid: 'BV1kt4y187yD', title: '山中常见生物记录：感觉是核桃举肢蛾高发期，核桃树上好多。这个舞姿挺特别的。', author: 'rRNA2021', play: 246, url: 'https://www.bilibili.com/video/BV1kt4y187yD' }],
  'hj-rust': [{ bvid: 'BV13g411m7hX', title: '盆栽无花果得了锈病不用怕，这个药喷一喷就可以解决问题', author: '程序员的天台', play: 6717, url: 'https://www.bilibili.com/video/BV13g411m7hX' }, { bvid: 'BV1zR4y1K7Uv', title: '什么是梨树锈病？梨树锈病我们应该怎么防治', author: '神秘人5588', play: 3888, url: 'https://www.bilibili.com/video/BV1zR4y1K7Uv' }],
  'hj-aphid': [{ bvid: 'BV1jfDyBEER9', title: '蚜虫明明这么小，为什么却能在短短几天里迅速占满整株植物？', author: '动物档案', play: 149387, url: 'https://www.bilibili.com/video/BV1jfDyBEER9' }, { bvid: 'BV1vR4y1P7Yp', title: '你见过蚜虫生宝宝吗？蚜虫帝国还真有趣！', author: '歪点子实验室', play: 127603, url: 'https://www.bilibili.com/video/BV1vR4y1P7Yp' }],
  'my-soft-rot': [{ bvid: 'BV1yS4y1F745', title: '蝴蝶兰为什么会得软腐病，生病了该怎么办？', author: '小婵婵婵姐', play: 7493, url: 'https://www.bilibili.com/video/BV1yS4y1F745' }, { bvid: 'BV1qz42127Gy', title: '【蝴蝶兰】高温天，警惕软腐病爆发', author: 'daodao喵', play: 4183, url: 'https://www.bilibili.com/video/BV1qz42127Gy' }],
  'my-stem-rot': [{ bvid: 'BV1sK4y1c7RT', title: '月季养护看图说话第二期：白绢病如何彻底治愈？', author: '娜家小花园', play: 13095, url: 'https://www.bilibili.com/video/BV1sK4y1c7RT' }, { bvid: 'BV1JEgLzQEWE', title: '蝴蝶兰长白绢病如何处理（省流：贵的换盆，便宜扔掉）', author: '兰花剩手', play: 5876, url: 'https://www.bilibili.com/video/BV1JEgLzQEWE' }],
  'sl-dry-rot': [{ bvid: 'BV1pd4y1G7Zd', title: '《百合种植时茎干腐烂如何避免（茎基腐病）》', author: '虚空卡比兽种花', play: 943, url: 'https://www.bilibili.com/video/BV1pd4y1G7Zd' }, { bvid: 'BV1JnYY6CEQ2', title: '看看干腐病与雷击痕的区别', author: '道文清风虞玄见', play: 541, url: 'https://www.bilibili.com/video/BV1JnYY6CEQ2' }],
  'sl-scab': [{ bvid: 'BV1tL411p7bz', title: '【ONE OK ROCK】”カサブタ|疮痂” 非官方MV|中文字幕', author: 'JAwyoliii', play: 10512, url: 'https://www.bilibili.com/video/BV1tL411p7bz' }, { bvid: 'BV1Zz42187L9', title: '别再问我家秋海棠是不是得疮痂病了！！！！', author: '馬馬-TATTOO', play: 1276, url: 'https://www.bilibili.com/video/BV1Zz42187L9' }],
  'cf-rust': [{ bvid: 'BV13g411m7hX', title: '盆栽无花果得了锈病不用怕，这个药喷一喷就可以解决问题', author: '程序员的天台', play: 6717, url: 'https://www.bilibili.com/video/BV13g411m7hX' }, { bvid: 'BV1zR4y1K7Uv', title: '什么是梨树锈病？梨树锈病我们应该怎么防治', author: '神秘人5588', play: 3888, url: 'https://www.bilibili.com/video/BV1zR4y1K7Uv' }],
  'cf-cbd': [{ bvid: 'BV1bEndzgEfN', title: '【𝐇𝐢-𝐑𝐞𝐬无损音质】｜《浆果》- TINY7 -‘You love me and gave me everything’', author: 'VV音乐局', play: 1073670, url: 'https://www.bilibili.com/video/BV1bEndzgEfN' }, { bvid: 'BV1v14y1o7s5', title: '歌单分享 -&gt; 浆果 by Tiny7CrosAGO', author: '不许有重复的用户名', play: 438340, url: 'https://www.bilibili.com/video/BV1v14y1o7s5' }],
  'rice-blast': [{ bvid: 'BV1Ze4y1N7sA', title: '水稻主要病害系列课程之稻瘟病的认识与防治办法', author: 'B10300212', play: 2111, url: 'https://www.bilibili.com/video/BV1Ze4y1N7sA' }, { bvid: 'BV1e34y1S7yr', title: '大家知道水稻病害稻瘟病吗？农业牛带大家科普一下', author: '农业牛', play: 1593, url: 'https://www.bilibili.com/video/BV1e34y1S7yr' }],
  'rice-sheath-blight': [{ bvid: 'BV1KvPAeHEEz', title: '水稻纹枯病', author: 'xiao小怪壮士', play: 946, url: 'https://www.bilibili.com/video/BV1KvPAeHEEz' }, { bvid: 'BV1EG41177PZ', title: '【说三农】水稻纹枯病', author: 'user_35133527489', play: 613, url: 'https://www.bilibili.com/video/BV1EG41177PZ' }],
  'maize-northern-blight': [{ bvid: 'BV1Lf4y1v7Hg', title: '玉米大斑病', author: '杯水梦', play: 499, url: 'https://www.bilibili.com/video/BV1Lf4y1v7Hg' }, { bvid: 'BV1iP4y1S7TU', title: '玉米大斑病，严重玉米可减产50%以上，教农民朋友如何区分大斑病', author: '玉米种植推荐讲解员', play: 241, url: 'https://www.bilibili.com/video/BV1iP4y1S7TU' }],
  'maize-southern-rust': [{ bvid: 'BV1in4y1f7DT', title: '防治玉米南方锈病，记住这三点，就能快速控制住', author: '睢阳农科', play: 288, url: 'https://www.bilibili.com/video/BV1in4y1f7DT' }],
  'potato-late-blight': [{ bvid: 'BV1kD4y1o7NW', title: '马铃薯晚疫病的病害循环-植保，植物保护', author: '八角经刀', play: 4876, url: 'https://www.bilibili.com/video/BV1kD4y1o7NW' }, { bvid: 'BV1QV4y1g7EA', title: '马铃薯晚疫病See how Potato Late Blight develops（自动英语字幕）', author: '番茄随笔', play: 2283, url: 'https://www.bilibili.com/video/BV1QV4y1g7EA' }],
  'potato-early-blight': [{ bvid: 'BV1eAVaeMEHc', title: '马铃薯早疫病发病规律及防治方法', author: '农业管理更轻松', play: 319, url: 'https://www.bilibili.com/video/BV1eAVaeMEHc' }, { bvid: 'BV1yf4y1Q7d3', title: '20200728-075313马铃薯早疫病', author: '地苹果之家', play: 253, url: 'https://www.bilibili.com/video/BV1yf4y1Q7d3' }],
  'tobacco-black-shank': [{ bvid: 'BV1hz421Y71k', title: '烟草黑胫病和黑腐病，烤烟两黑病如何防治', author: '月公子二月', play: 393, url: 'https://www.bilibili.com/video/BV1hz421Y71k' }],
  'tobacco-mosaic': [{ bvid: 'BV1Tr4y1z7Vr', title: '烟草花叶病毒实验', author: '何一讲堂', play: 11556, url: 'https://www.bilibili.com/video/BV1Tr4y1z7Vr' }, { bvid: 'BV1WPL96PE9u', title: '“样本零号”：让人类认识病毒的烟草花叶病植物', author: '兽史编辑部', play: 279, url: 'https://www.bilibili.com/video/BV1WPL96PE9u' }],
  'sugarcane-smut': [{ bvid: 'BV1Ky4y1878p', title: '高粱黑穗病及其防治', author: '百农国创', play: 292, url: 'https://www.bilibili.com/video/BV1Ky4y1878p' }, { bvid: 'BV1gAeRzzE3F', title: '小麦散黑穗病 小麦病害 粮食作物病害 大田作物病害植物病理病原物植物病虫害标本农林院校展览馆标本馆设计装修河南·新乡绿保标本监制研发中心', author: '植物病虫害标本工作室', play: 36, url: 'https://www.bilibili.com/video/BV1gAeRzzE3F' }],
  'mango-anthracnose': [{ bvid: 'BV1wRC2B5EWy', title: '【菌魔之祸 No.001 细菌类·炭疽杆菌】百年不死的 “孢子杀手”', author: '喵教授ProfessorMeow', play: 369756, url: 'https://www.bilibili.com/video/BV1wRC2B5EWy' }, { bvid: 'BV1XH4y1c7LE', title: '山东一地发现炭疽病例，5人被隔离治疗！皆为养殖场工作人员', author: '掌闻视讯', play: 224648, url: 'https://www.bilibili.com/video/BV1XH4y1c7LE' }],
  'mango-powdery': [{ bvid: 'BV1tf4y1A7Jj', title: '红蜘蛛、白粉病、蚜虫等常见病虫害防治教学。养花必懂小知识。', author: '老花医', play: 101087, url: 'https://www.bilibili.com/video/BV1tf4y1A7Jj' }, { bvid: 'BV1c4411s7Hs', title: '治疗月季花白粉病方法虽多，但是这个方法，玉痕自己测试最靠谱', author: '痕玉', play: 47321, url: 'https://www.bilibili.com/video/BV1c4411s7Hs' }],
  'banana-leaf-spot': [{ bvid: 'BV1pm4y1z7pK', title: '叶斑病和炭疽病区别与防治', author: '广东海臣农业老李', play: 13910, url: 'https://www.bilibili.com/video/BV1pm4y1z7pK' }, { bvid: 'BV1hm421N76G', title: '细菌性叶斑病  瓜友不能忽视 很容易就有！', author: '袁宝玲-农业技术推广', play: 7025, url: 'https://www.bilibili.com/video/BV1hm421N76G' }],
  'banana-fusarium-wilt': [{ bvid: 'BV1ajrwYNEfP', title: '【R&amp;B】枯萎病感染者,但你在东方遇见了奇怪的“人类”…', author: '当代撸逊', play: 481609, url: 'https://www.bilibili.com/video/BV1ajrwYNEfP' }, { bvid: 'BV1HyM7zRE8Y', title: '枯萎病马克', author: '哲学的G', play: 342111, url: 'https://www.bilibili.com/video/BV1HyM7zRE8Y' }],
  'dragonfruit-canker': [{ bvid: 'BV1544y1F7EB', title: '刚发芽的火龙果苗如果感染了溃疡病，果农建议：一定要狠心修剪掉', author: '新果农文哥', play: 905, url: 'https://www.bilibili.com/video/BV1544y1F7EB' }],
  'dragonfruit-stem-rot': [{ bvid: 'BV11ToXYMEHw', title: '芦笋茎枯病  植物病理显微玻片标本 生物切片  蔬菜病害  芦笋病害 农作物病害标本  展览馆 标本馆 源头植物病害标本 植物害虫标本 昆虫标本 专业供应商', author: '植物病虫害标本工作室', play: 22, url: 'https://www.bilibili.com/video/BV11ToXYMEHw' }],
  'strawberry-gray-mold': [{ bvid: 'BV1vakMBQEBJ', title: '草莓灰霉病的症状和治疗方法，灰霉病主要是低温高湿病害，因此治疗时我们可以先进行物理防治：降低湿度提高温度。如果还不行就给它上化学防治：腐霉利，嘧霉胺，啶酰菌胺', author: '二丘同学', play: 3028, url: 'https://www.bilibili.com/video/BV1vakMBQEBJ' }, { bvid: 'BV1D5411P7FB', title: '草莓灰霉病如何防治，快试试这3种防治措施', author: '叶雨拾光', play: 2108, url: 'https://www.bilibili.com/video/BV1D5411P7FB' }],
  'strawberry-powdery': [{ bvid: 'BV1BT4y1279b', title: '草莓白粉病，病因分析及防治措施', author: '手艺人飞羽', play: 14146, url: 'https://www.bilibili.com/video/BV1BT4y1279b' }, { bvid: 'BV17HAwzoEnK', title: '草莓白粉病绿色治疗方法，针对有花有果的草莓得了白粉病，尽量别用农药，用点这种绿色的方法', author: '二丘同学', play: 6258, url: 'https://www.bilibili.com/video/BV17HAwzoEnK' }],
  'kiwi-canker': [{ bvid: 'BV1nt4y1t7b3', title: '兰建彬博士：猕猴桃溃疡病的综合防控', author: '科特派KOKIN', play: 540, url: 'https://www.bilibili.com/video/BV1nt4y1t7b3' }, { bvid: 'BV1NR4y1V735', title: '如何区分猕猴桃伤流和溃疡病', author: '高山猕猴桃', play: 128, url: 'https://www.bilibili.com/video/BV1NR4y1V735' }],
  'kiwi-brown-spot': [{ bvid: 'BV1aEKkeZEij', title: '实验了半年，杨梅褐斑病得到控制，产量起来了', author: '振新的农场生活', play: 5284, url: 'https://www.bilibili.com/video/BV1aEKkeZEij' }, { bvid: 'BV1zw411C7b6', title: '【文心兰】褐斑病，焦叶常见病斑', author: 'daodao喵', play: 3638, url: 'https://www.bilibili.com/video/BV1zw411C7b6' }],
  'tomato-late-blight': [{ bvid: 'BV1LuRMBDEC3', title: '番茄晚疫病烂到主杆叶柄？这一步做错基本全军覆没', author: '荒野拾遗录', play: 4694, url: 'https://www.bilibili.com/video/BV1LuRMBDEC3' }, { bvid: 'BV13PGn65Edx', title: '2026番茄种植实践day94🍅晚疫病和斑萎病毒 发生案例对比 | 星露谷地球OL', author: '瓦罗家', play: 2731, url: 'https://www.bilibili.com/video/BV13PGn65Edx' }],
  'tomato-virus': [{ bvid: 'BV18hMMzCE7e', title: '90%家庭种植番茄踩的坑，番茄小叶病≠病毒病！说“病毒病”的都是半吊子，真·解决方案在这', author: '荒野拾遗录', play: 18093, url: 'https://www.bilibili.com/video/BV18hMMzCE7e' }, { bvid: 'BV1H94y1x77Y', title: '番茄病毒病，这样做！', author: '袁宝玲-农业技术推广', play: 13481, url: 'https://www.bilibili.com/video/BV1H94y1x77Y' }],
  'pepper-phytophthora': [{ bvid: 'BV19w3U6xEm9', title: '一脚无穷活体疫病，对手爽抽疫病牌，最难成就达成！无穷大攻击的活体疫病能洗无穷张疫病？', author: '炉石水哥', play: 44494, url: 'https://www.bilibili.com/video/BV19w3U6xEm9' }, { bvid: 'BV1Dx411r72x', title: '中外疫病史', author: '橘子洲头2016', play: 24421, url: 'https://www.bilibili.com/video/BV1Dx411r72x' }],
  'pepper-anthracnose': [{ bvid: 'BV15L411974N', title: '辣椒炭疽病识别与防治', author: '中原农村信息港', play: 671, url: 'https://www.bilibili.com/video/BV15L411974N' }],
  'cucumber-downy': [{ bvid: 'BV1QL411B7bd', title: '黄瓜染上黄斑病、白粉病、霜霉病怎么办？别慌！处理方法相当简单', author: '农人旺旺', play: 5411, url: 'https://www.bilibili.com/video/BV1QL411B7bd' }, { bvid: 'BV1gv4y1g79h', title: '黄瓜霜霉病的识别，与科学防治', author: '袁宝玲-农业技术推广', play: 5013, url: 'https://www.bilibili.com/video/BV1gv4y1g79h' }],
  'cucumber-powdery': [{ bvid: 'BV1tf4y1A7Jj', title: '红蜘蛛、白粉病、蚜虫等常见病虫害防治教学。养花必懂小知识。', author: '老花医', play: 101087, url: 'https://www.bilibili.com/video/BV1tf4y1A7Jj' }, { bvid: 'BV1c4411s7Hs', title: '治疗月季花白粉病方法虽多，但是这个方法，玉痕自己测试最靠谱', author: '痕玉', play: 47321, url: 'https://www.bilibili.com/video/BV1c4411s7Hs' }],
  'grape-downy': [{ bvid: 'BV1xz421i7Tj', title: '【宾川农事】葡萄霜霉病危害及防治方式！', author: '宾川纳溪河葡萄研究所', play: 1038, url: 'https://www.bilibili.com/video/BV1xz421i7Tj' }, { bvid: 'BV14U4y1P7Tz', title: '葡萄霜霉病，用这三个配方防治，就能一季不发生', author: '睢阳农科', play: 891, url: 'https://www.bilibili.com/video/BV14U4y1P7Tz' }],
  'grape-white-rot': [{ bvid: 'BV1wt4y1577Y', title: '葡萄白腐病的是葡萄烂果的首要原因', author: '偷吃月亮3', play: 366, url: 'https://www.bilibili.com/video/BV1wt4y1577Y' }, { bvid: 'BV1mc41157EU', title: '葡萄炭疽病白腐病防治', author: '葡萄那些事', play: 219, url: 'https://www.bilibili.com/video/BV1mc41157EU' }],
  'peach-brown-rot': [{ bvid: 'BV1ugep6eEHZ', title: '豆包说是褐腐病，水果里面全烂的', author: '鱼哲小哥', play: 595, url: 'https://www.bilibili.com/video/BV1ugep6eEHZ' }, { bvid: 'BV1phgY64EgE', title: '梨褐腐病', author: '三农弟兄', play: 454, url: 'https://www.bilibili.com/video/BV1phgY64EgE' }],
  'peach-bacterial-shot-hole': [{ bvid: 'BV1HYubzdEwM', title: '桃树穿孔病，如何防治，快来看看', author: '新三农老姚', play: 1076, url: 'https://www.bilibili.com/video/BV1HYubzdEwM' }, { bvid: 'BV1JaeBzyES5', title: '大樱桃叶部常见病害：细菌性穿孔病的发病特点与预防技巧', author: '大樱桃砖家', play: 176, url: 'https://www.bilibili.com/video/BV1JaeBzyES5' }],
  'ginger-bacterial-wilt': [{ bvid: 'BV1nb411L7eW', title: '生姜姜瘟的综合防治方法', author: '爱华生态', play: 768, url: 'https://www.bilibili.com/video/BV1nb411L7eW' }, { bvid: 'BV1sb411L7kH', title: '生姜姜瘟的防治措施', author: '爱华生态', play: 494, url: 'https://www.bilibili.com/video/BV1sb411L7kH' }],
  'ginger-anthracnose': [{ bvid: 'BV1pm4y1z7pK', title: '叶斑病和炭疽病区别与防治', author: '广东海臣农业老李', play: 13910, url: 'https://www.bilibili.com/video/BV1pm4y1z7pK' }, { bvid: 'BV1bD421G7nk', title: '番茄炭疽病，这样防治才有效！', author: '袁宝玲-农业技术推广', play: 7302, url: 'https://www.bilibili.com/video/BV1bD421G7nk' }],
  'shiitake-trichoderma': [{ bvid: 'BV1jF411o7U6', title: '分享这部视频，去污染你朋友的耳朵[doge]', author: 'T_H_U_I', play: 169595, url: 'https://www.bilibili.com/video/BV1jF411o7U6' }, { bvid: 'BV1KH4y1A7KG', title: '【环世界】生物科技DLC 攻略 污染防治与利用', author: 'EKLazy', play: 159311, url: 'https://www.bilibili.com/video/BV1KH4y1A7KG' }],
  'chonglou-root-rot': [{ bvid: 'BV1AP4y1F7eC', title: '草莓突然倒塌，度夏红中柱，根腐，炭疽病！', author: '手艺人飞羽', play: 18181, url: 'https://www.bilibili.com/video/BV1AP4y1F7eC' }, { bvid: 'BV155411Q7xy', title: '植物烂根有信号，根腐病早知道早预防', author: '美味大解析', play: 17585, url: 'https://www.bilibili.com/video/BV155411Q7xy' }],
  'chonglou-leaf-spot': [{ bvid: 'BV1pm4y1z7pK', title: '叶斑病和炭疽病区别与防治', author: '广东海臣农业老李', play: 13910, url: 'https://www.bilibili.com/video/BV1pm4y1z7pK' }, { bvid: 'BV1hm421N76G', title: '细菌性叶斑病  瓜友不能忽视 很容易就有！', author: '袁宝玲-农业技术推广', play: 7025, url: 'https://www.bilibili.com/video/BV1hm421N76G' }],
  'huangjing-root-rot': [{ bvid: 'BV1AP4y1F7eC', title: '草莓突然倒塌，度夏红中柱，根腐，炭疽病！', author: '手艺人飞羽', play: 18181, url: 'https://www.bilibili.com/video/BV1AP4y1F7eC' }, { bvid: 'BV155411Q7xy', title: '植物烂根有信号，根腐病早知道早预防', author: '美味大解析', play: 17585, url: 'https://www.bilibili.com/video/BV155411Q7xy' }],
  'huangjing-leaf-blight': [{ bvid: 'BV1pm4y1z7pK', title: '叶斑病和炭疽病区别与防治', author: '广东海臣农业老李', play: 13910, url: 'https://www.bilibili.com/video/BV1pm4y1z7pK' }, { bvid: 'BV1hm421N76G', title: '细菌性叶斑病  瓜友不能忽视 很容易就有！', author: '袁宝玲-农业技术推广', play: 7025, url: 'https://www.bilibili.com/video/BV1hm421N76G' }],
  'peanut-leaf-spot': [{ bvid: 'BV1xZ36e1E8c', title: '花生种植者必看：叶斑病防治技巧与实战', author: '农业管理更轻松', play: 380, url: 'https://www.bilibili.com/video/BV1xZ36e1E8c' }],
  'peanut-rust': [{ bvid: 'BV13g411m7hX', title: '盆栽无花果得了锈病不用怕，这个药喷一喷就可以解决问题', author: '程序员的天台', play: 6717, url: 'https://www.bilibili.com/video/BV13g411m7hX' }, { bvid: 'BV1zR4y1K7Uv', title: '什么是梨树锈病？梨树锈病我们应该怎么防治', author: '神秘人5588', play: 3888, url: 'https://www.bilibili.com/video/BV1zR4y1K7Uv' }],
  'sq-root-rot': [{ bvid: 'BV1AP4y1F7eC', title: '草莓突然倒塌，度夏红中柱，根腐，炭疽病！', author: '手艺人飞羽', play: 18181, url: 'https://www.bilibili.com/video/BV1AP4y1F7eC' }, { bvid: 'BV155411Q7xy', title: '植物烂根有信号，根腐病早知道早预防', author: '美味大解析', play: 17585, url: 'https://www.bilibili.com/video/BV155411Q7xy' }],
  'sq-black-spot': [{ bvid: 'BV1qE411y7Kd', title: '黑斑病对于月季花，很多花友都束手无策，其实治疗黑斑病还是很简单的，关键是方法', author: '痕玉', play: 43809, url: 'https://www.bilibili.com/video/BV1qE411y7Kd' }, { bvid: 'BV1Kv411J7Ch', title: '月季得了黑斑病不用怕，介绍一款特效药解君愁，亲试特别有效哦', author: '娜家小花园', play: 33681, url: 'https://www.bilibili.com/video/BV1Kv411J7Ch' }],
  'sq-grey-mold': [{ bvid: 'BV1T44y1v7Mh', title: '【海妈园艺课堂】冬季高发灰霉病 三招教你轻松搞定', author: '海蒂的花园', play: 11391, url: 'https://www.bilibili.com/video/BV1T44y1v7Mh' }, { bvid: 'BV1sk4y1h74F', title: '鲜花灰霉的处理方法和预防技巧详解', author: '海棠小院521', play: 6917, url: 'https://www.bilibili.com/video/BV1sk4y1h74F' }],
  'sq-nutrient': [{ bvid: 'BV1dh411U7Aa', title: '氮磷钾对植物的作用以及缺素症状', author: '乐胜妙吉祥', play: 32060, url: 'https://www.bilibili.com/video/BV1dh411U7Aa' }, { bvid: 'BV1BQ4y1P7Wm', title: '月季缺素症的表现和对策', author: '娜家小花园', play: 20208, url: 'https://www.bilibili.com/video/BV1BQ4y1P7Wm' }],
  'bb-grey-mold': [{ bvid: 'BV1U3J3zVEx6', title: '一防、二控、三打药能让蓝莓远离灰霉病', author: '京乐收蓝莓肥料中心', play: 1323, url: 'https://www.bilibili.com/video/BV1U3J3zVEx6' }, { bvid: 'BV1GrQwB9EtR', title: '盆栽蓝莓果期灰霉病防治', author: '种果果的贝子', play: 2053, url: 'https://www.bilibili.com/video/BV1GrQwB9EtR' }],
  'bb-chlorosis': [{ bvid: 'BV1GfbX6yEJL', title: '第34集:缺铁性黄叶，你还在越补越黄？', author: '磷酸2氢钾', play: 13203, url: 'https://www.bilibili.com/video/BV1GfbX6yEJL' }, { bvid: 'BV1MpRaYSEfp', title: '缺铁还是缺镁?', author: 'THirTyWang', play: 10510, url: 'https://www.bilibili.com/video/BV1MpRaYSEfp' }],
  'bb-leaf-spot': [{ bvid: 'BV1pm4y1z7pK', title: '叶斑病和炭疽病区别与防治', author: '广东海臣农业老李', play: 13910, url: 'https://www.bilibili.com/video/BV1pm4y1z7pK' }, { bvid: 'BV1hm421N76G', title: '细菌性叶斑病  瓜友不能忽视 很容易就有！', author: '袁宝玲-农业技术推广', play: 7025, url: 'https://www.bilibili.com/video/BV1hm421N76G' }],
  'ct-hlb': [{ bvid: 'BV1kM411d7QW', title: '柑橘黄龙病的果实会致癌不能吃？这是真的吗？', author: '柑橘那些事老黑', play: 8390, url: 'https://www.bilibili.com/video/BV1kM411d7QW' }, { bvid: 'BV1gy4y1C7EL', title: '柑橘黄龙病简介及防治', author: '我在五环外种地', play: 6141, url: 'https://www.bilibili.com/video/BV1gy4y1C7EL' }],
  'ct-canker': [{ bvid: 'BV1uT4y137re', title: '柑橘溃疡病，掌握好防治时间和方法，省钱又增效！', author: '蜜蜂TV农业知识短视频', play: 1091, url: 'https://www.bilibili.com/video/BV1uT4y137re' }, { bvid: 'BV19Z4y1x7VH', title: '柑橘溃疡病，为什么难以防治？原因大揭秘！', author: '蜜蜂TV农业知识短视频', play: 577, url: 'https://www.bilibili.com/video/BV19Z4y1x7VH' }],
  'ct-mite': [{ bvid: 'BV1aS4y1Q7S2', title: '【海妈园艺课堂】灭不掉的红蜘蛛 教你一招致命', author: '海蒂的花园', play: 118807, url: 'https://www.bilibili.com/video/BV1aS4y1Q7S2' }],
  'ct-leafminer': [{ bvid: 'BV14S421R7HF', title: '打算放晚夏梢的朋友要谨防柑橘潜叶蛾', author: '柑橘那些事老黑', play: 738, url: 'https://www.bilibili.com/video/BV14S421R7HF' }, { bvid: 'BV1zVY76AEfy', title: '柑橘潜叶蛾危害嫩梢，梢作废影响来年产量', author: '橙弟小刘', play: 239, url: 'https://www.bilibili.com/video/BV1zVY76AEfy' }],
}


/* ===== 结构化匹配校验（内容治理） =====
   历史映射来自关键词搜索，混入了观赏花卉、游戏、音乐、医学等无关视频
   （例如三七黑斑病配到「月季花黑斑病」）。错误的防治视频比没有视频更危险：
   现在要求标题同时满足「目标作物 + 病害语境 + 排除非农主题」才允许展示，
   没有高置信结果时返回空数组，详情页自动回退到实拍图 + 站外搜索入口。 */
const CROP_HINTS: Record<string, string[]> = {
  tea: ['茶'], tm: ['天麻'], wn: ['核桃'], hj: ['花椒'], my: ['魔芋'], sl: ['石榴'],
  cf: ['咖啡'], rice: ['水稻', '稻'], maize: ['玉米'], potato: ['马铃薯', '土豆'],
  tobacco: ['烟草', '烤烟'], sugarcane: ['甘蔗'], mango: ['芒果'], banana: ['香蕉'],
  dragonfruit: ['火龙果'], strawberry: ['草莓'], kiwi: ['猕猴桃'], tomato: ['番茄'],
  pepper: ['辣椒'], cucumber: ['黄瓜'], grape: ['葡萄'], peach: ['桃', '樱桃'],
  ginger: ['生姜', '姜'], shiitake: ['香菇'], chonglou: ['重楼'], huangjing: ['黄精'],
  peanut: ['花生'], sq: ['三七', '田七'], bb: ['蓝莓'], ct: ['柑橘', '橙', '橘']
}
const DISEASE_WORDS = [
  '病', '疫', '斑', '腐', '霉', '虫', '螨', '蛾', '防治', '防控', '预防', '缺素',
  '黄叶', '锈', '枯', '识别', '症状', '用药', '穿孔', '白粉', '霜霉', '炭疽', '姜瘟'
]
const BLOCK_WORDS = [
  '月季', '蝴蝶兰', '文心兰', '兰花', '歌单', 'MV', 'R&B', '炉石', '饥荒', '环世界',
  '星露谷', '炭疽杆菌', '致癌', '病例', '隔离', '游戏', '音乐', 'DLC', 'Hi-Res',
  '病毒实验', '标本', '字幕组', '盘点', '吃茶声控', '解茶'
]

/** 只返回经结构化校验的视频；无合格结果时前端不展示视频卡 */
export const diseaseVideosOf = (diseaseId: string): DiseaseVideo[] => {
  const hints = CROP_HINTS[diseaseId.split('-')[0]] || []
  return (MAP[diseaseId] || []).filter((v) => {
    const t = v.title
    if (BLOCK_WORDS.some((w) => t.includes(w))) return false
    if (!DISEASE_WORDS.some((w) => t.includes(w))) return false
    return !hints.length || hints.some((h) => t.includes(h))
  })
}
