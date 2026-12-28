package cn.qiqu.pilot;

import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Set;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 *
 * 将结果卡片分为“运输中”和“待取件”两组。
 * 只读取 block 文本，返回原字符串引用，不修改输入内容；纯 Java 8，无第三方依赖。
 * transit 始终保留输入相对顺序；pickup 默认按淘宝/京东/拼多多/其他稳定分组，
 * byLocation=true 时按取件地点稳定聚类，未知或空地点置于尾部。
 */
public final class ParcelSections {

    private static final int PLATFORM_TAOBAO = 0;
    private static final int PLATFORM_JD = 1;
    private static final int PLATFORM_PDD = 2;
    private static final int PLATFORM_OTHER = 3;

    private static final String[] PLATFORM_KEYWORDS = {
            "淘宝", "天猫", "淘特", "聚划算", "阿里巴巴",
            "京东",
            "拼多多"
    };
    private static final int[] PLATFORM_VALUES = {
            PLATFORM_TAOBAO, PLATFORM_TAOBAO, PLATFORM_TAOBAO, PLATFORM_TAOBAO, PLATFORM_TAOBAO,
            PLATFORM_JD,
            PLATFORM_PDD
    };

    private static final String[] FINAL_TERMS = {
            "已取件", "已取出", "已取走", "已领取", "已领走", "已取货", "已领件",
            "取件成功", "取件完成", "已完成取件",
            "已退件", "已退回", "已退货", "已退运", "已拒收", "已取消", "待取消",
            "已作废", "已过期", "已失效", "已关闭", "已拦截", "已丢件", "已遗失",
            "已出柜", "已离柜"
    };

    /** 明确的“尚未可取而排除”表述，优先于待取状态但弱于终态。 */
    private static final String[] HARD_NEGATIVE_TERMS = {
            "未到站", "未到达", "未抵达", "未到店", "未到柜", "未入柜", "未投柜", "未上架",
            "待入柜", "待上架", "待入库", "准备入柜", "等待入柜", "预入柜",
            "预计到站", "预计到达", "预计入柜", "即将到站", "即将到达", "即将入柜",
            "将到站", "将入柜"
    };

    /** 明确待取/已可取的表述，无需取件码。 */
    private static final String[] STRONG_POSITIVE_TERMS = {
            "待取件", "待取货", "待取", "待领取", "待提取", "待自提",
            "请取件", "请取货", "请及时取件", "请尽快取件", "请前往取件", "请到店取件",
            "请凭取件码", "凭取件码", "可取件", "可领取", "可提取", "可自提", "请自提",
            "等待取件", "等待领取", "到站待取", "到店待取", "到柜待取", "入柜待取",
            "已入柜", "已投柜", "已到柜",
            "已放入快递柜", "已放至快递柜", "已存入快递柜", "已存入丰巢",
            "已投递至快递柜", "已投递至驿站", "已投递至代收点",
            "已送达驿站", "已送达代收点", "已送达取件点",
            "已送至驿站", "已放至驿站", "已放置驿站", "已存驿站", "暂存驿站", "暂存快递柜",
            "驿站入库", "代收点入库"
    };

    /** 较弱推断，仍需有效取件码。 */
    private static final String[] WEAK_POSITIVE_TERMS = {
            "入柜", "投柜",
            "已上架",
            "已到站", "到站",
            "已到驿站", "已到达驿站", "到达驿站", "已抵达驿站", "抵达驿站",
            "已到代收点", "已到达代收点", "到达代收点",
            "已到取件点", "已到达取件点", "到达取件点",
            "已到店"
    };

    private static final String[] NEGATION_ENDINGS = {
            "未", "没", "没有", "不", "不要", "无法", "不能", "勿", "请勿",
            "待", "将", "拟", "预", "非"
    };

    private static final String[] NEGATION_CONTAINS = {
            "尚未", "还未", "暂未", "没有", "无法", "不能", "不要", "请勿",
            "即将", "预计", "准备", "等待", "将于", "将在", "拟于", "预定", "预约",
            "暂不", "并不", "从未", "并未"
    };

    private static final Set<String> UNKNOWN_LOCATIONS = new HashSet<String>();

    static {
        String[] values = {
                "未识别取件位置", "未识别位置", "未识别", "未知取件位置", "未知地点", "未知位置", "未知",
                "暂无取件位置", "暂无位置", "暂无", "无取件位置", "无位置", "无", "没有位置",
                "待补充", "待确认", "待更新", "未提供", "未获取", "未填写", "空",
                "不适用", "不涉及", "请查看短信", "请以短信为准", "见取件码", "见短信",
                "自提", "自提点", "null", "none", "nil", "na"
        };
        for (int i = 0; i < values.length; i++) {
            UNKNOWN_LOCATIONS.add(values[i]);
        }
    }

    private static final Pattern UNIT_ID = Pattern.compile(
            "([0-9]+|[零一二三四五六七八九十百千万两]{1,6}|[a-z]|[东南西北中上下前后左右])"
                    + "(?:号)?(单元|柜|架|层|格|门|箱|区|座|栋|幢|楼|店|侧|室|口)");

    private static final Pattern GATE_NAME = Pattern.compile(
            "(东北|西北|东南|西南|东|西|南|北|正|中|前|后|侧)(?:[0-9]+号?)?(?:大|小|侧)?门");

    private static final String[] LOCKER_TERMS = {
            "快递柜", "智能柜", "自提柜", "取件柜", "寄存柜", "存储柜", "丰巢柜", "菜鸟柜", "柜"
    };

    private static final String[] STATION_TERMS = {
            "驿站", "服务站", "服务点", "站点", "服务部", "收发室", "代收点", "自提点", "取件点",
            "门卫", "物业", "便利店", "超市", "小卖部"
    };

    private static final String[] BRAND_TERMS = {
            "丰巢", "菜鸟", "速递易", "近邻宝", "日日顺", "格格", "富友", "中邮", "邮政",
            "兔喜", "妈妈驿站", "驿收发", "溪鸟", "京东", "顺丰", "中通", "圆通", "申通",
            "韵达", "极兔", "百世", "德邦", "ems"
    };

    private ParcelSections() {
    }

    /** 返回运输中的 block，保持输入相对顺序；null 也原样归入以避免丢数据。 */
    public static List<String> transit(List<String> blocks) {
        List<String> out = new ArrayList<String>();
        if (blocks == null) {
            return out;
        }
        for (int i = 0; i < blocks.size(); i++) {
            String raw = blocks.get(i);
            if (raw == null) {
                out.add(null);
                continue;
            }
            BlockInfo info = parseBlock(raw);
            if (!info.pickup) {
                out.add(raw);
            }
        }
        return out;
    }

    /**
     * 返回待取件的 block。byLocation=false 时按平台固定顺序稳定分组；
     * byLocation=true 时按相似地点稳定聚类，未知/空地点置尾。
     */
    public static List<String> pickup(List<String> blocks, boolean byLocation) {
        List<String> out = new ArrayList<String>();
        if (blocks == null) {
            return out;
        }
        if (byLocation) {
            List<PickupGroup> groups = pickupGroups(blocks);
            for (int g = 0; g < groups.size(); g++) {
                out.addAll(groups.get(g).getBlocks());
            }
            return out;
        }
        List<BlockInfo> infos = new ArrayList<BlockInfo>(blocks.size());
        for (int i = 0; i < blocks.size(); i++) {
            String raw = blocks.get(i);
            infos.add(raw == null ? null : parseBlock(raw));
        }
        List<List<String>> buckets = new ArrayList<List<String>>(4);
        for (int i = 0; i < 4; i++) {
            buckets.add(new ArrayList<String>());
        }
        for (int i = 0; i < blocks.size(); i++) {
            BlockInfo info = infos.get(i);
            if (info != null && info.pickup) {
                buckets.get(info.platformRank).add(blocks.get(i));
            }
        }
        for (int i = 0; i < buckets.size(); i++) {
            out.addAll(buckets.get(i));
        }
        return out;
    }

    /**
     * 按取件地点聚类的待取件分组。已知地点按首次出现顺序稳定聚类，分组内保持输入
     * 相对顺序；未知或空地点合并为末尾一个“未知”分组。null 元素与原 pickup 一致跳过。
     */
    public static List<PickupGroup> pickupGroups(List<String> blocks) {
        List<PickupGroup> result = new ArrayList<PickupGroup>();
        if (blocks == null) {
            return result;
        }
        List<LocationGroup> groups = new ArrayList<LocationGroup>();
        List<String> unknown = new ArrayList<String>();
        for (int i = 0; i < blocks.size(); i++) {
            String raw = blocks.get(i);
            if (raw == null) {
                continue;
            }
            BlockInfo info = parseBlock(raw);
            if (!info.pickup) {
                continue;
            }
            String rawLocation = info.pickupLocation;
            String norm = normalizeLocation(rawLocation);
            if (norm.length() == 0) {
                unknown.add(raw);
                continue;
            }
            LocationFeatures features = extractFeatures(rawLocation);
            LocationGroup target = null;
            for (int g = 0; g < groups.size(); g++) {
                LocationGroup candidate = groups.get(g);
                if (isCompatibleWithGroup(norm, features, candidate)) {
                    target = candidate;
                    break;
                }
            }
            if (target == null) {
                String label = rawLocation == null ? "" : rawLocation.trim();
                if (label.length() == 0) {
                    label = norm;
                }
                target = new LocationGroup(norm, features, label);
                groups.add(target);
            } else {
                target.memberFeatures.add(features);
            }
            target.blocks.add(raw);
        }
        for (int g = 0; g < groups.size(); g++) {
            LocationGroup group = groups.get(g);
            result.add(new PickupGroup(group.label, false, group.blocks));
        }
        if (!unknown.isEmpty()) {
            result.add(new PickupGroup("未知", true, unknown));
        }
        return result;
    }

    /** 按地点分组后的待取件分组；getBlocks() 保持输入相对顺序。 */
    public static final class PickupGroup {
        private final String location;
        private final boolean unknown;
        private final List<String> blocks;

        PickupGroup(String location, boolean unknown, List<String> blocks) {
            this.location = location;
            this.unknown = unknown;
            this.blocks = blocks;
        }

        public String getLocation() {
            return location;
        }

        public boolean isUnknown() {
            return unknown;
        }

        public int size() {
            return blocks.size();
        }

        public List<String> getBlocks() {
            return blocks;
        }
    }

    private static final class PackageInfo {
        boolean seenOrderStatus;
        boolean seenLogistics;
        boolean seenCode;
        boolean seenPoint;
        boolean seenCarrier;
        boolean seenNode;
        String orderStatus = "";
        String logistics = "";
        String code = "";
        String point = "";
        String node = "";
    }

    private static final class BlockInfo {
        String header = "";
        int platformRank = PLATFORM_OTHER;
        boolean pickup;
        String pickupLocation = "";
        final List<PackageInfo> packages = new ArrayList<PackageInfo>();
    }

    private static final class LocationGroup {
        final String norm;
        final LocationFeatures features;
        final String label;
        final List<LocationFeatures> memberFeatures = new ArrayList<LocationFeatures>();
        final List<String> blocks = new ArrayList<String>();

        LocationGroup(String norm, LocationFeatures features, String label) {
            this.norm = norm;
            this.features = features;
            this.label = label;
            this.memberFeatures.add(features);
        }
    }

    private static final class LocationFeatures {
        final List<String> ids = new ArrayList<String>();
        final List<String> units = new ArrayList<String>();
        final List<String> gates = new ArrayList<String>();
        final List<String> brands = new ArrayList<String>();
        final List<String> siteTypes = new ArrayList<String>();
    }

    private static BlockInfo parseBlock(String raw) {
        BlockInfo info = new BlockInfo();
        List<String> lines = splitLines(raw);
        String firstLine = "";

        for (int i = 0; i < lines.size(); i++) {
            String line = lines.get(i);
            if (isStaleLine(line)) {
                continue;
            }
            if (firstLine.length() == 0) {
                firstLine = line;
            }
            if (info.header.length() == 0 && line.startsWith("【") && line.indexOf('】') > 0) {
                info.header = line;
            }
        }
        info.platformRank = resolvePlatform(info.header, firstLine, lines);

        boolean hasMarkers = false;
        for (int i = 0; i < lines.size(); i++) {
            if (isPackageMarker(lines.get(i))) {
                hasMarkers = true;
                break;
            }
        }

        PackageInfo current = null;
        PackageInfo pre = null;
        boolean afterMarker = false;
        for (int i = 0; i < lines.size(); i++) {
            String line = lines.get(i);
            if (isStaleLine(line)) {
                continue;
            }
            if (isPackageMarker(line)) {
                if (hasMarkers) {
                    current = new PackageInfo();
                    info.packages.add(current);
                    afterMarker = true;
                }
                continue;
            }
            if (line.startsWith("【") && line.indexOf('】') > 0) {
                continue;
            }
            if (fieldKey(line).length() == 0) {
                continue;
            }
            if (hasMarkers) {
                if (!afterMarker) {
                    if (pre == null) {
                        pre = new PackageInfo();
                    }
                    applyFieldOnce(pre, line);
                } else if (current != null) {
                    applyFieldOnce(current, line);
                }
            } else {
                if (current == null) {
                    current = new PackageInfo();
                    info.packages.add(current);
                } else if (startsNewPackage(current, line)) {
                    current = new PackageInfo();
                    info.packages.add(current);
                }
                applyFieldOnce(current, line);
            }
        }

        if (hasMarkers && pre != null && hasAnyField(pre)) {
            if (info.packages.isEmpty()) {
                info.packages.add(pre);
            } else {
                mergeMissing(info.packages.get(0), pre);
            }
        }

        // 订单状态属于整张订单；包裹级物流状态为空的包裹可回退到该状态。
        if (hasMarkers && pre != null && pre.seenOrderStatus) {
            for (int i = 0; i < info.packages.size(); i++) {
                PackageInfo p = info.packages.get(i);
                if (!p.seenOrderStatus) {
                    p.seenOrderStatus = true;
                    p.orderStatus = pre.orderStatus;
                }
            }
        }

        evaluatePicking(info);
        return info;
    }

    private static List<String> splitLines(String raw) {
        List<String> lines = new ArrayList<String>();
        int start = 0;
        for (int i = 0; i <= raw.length(); i++) {
            if (i == raw.length() || raw.charAt(i) == '\n' || raw.charAt(i) == '\r') {
                String line = raw.substring(start, i).trim();
                if (line.length() > 0) {
                    lines.add(line);
                }
                start = i + 1;
            }
        }
        return lines;
    }

    private static boolean isStaleLine(String line) {
        return line.startsWith("旧结果：") || line.startsWith("旧结果:");
    }

    private static boolean isPackageMarker(String line) {
        if (!line.startsWith("包裹")) {
            return false;
        }
        int i = 2;
        while (i < line.length() && (line.charAt(i) == ' ' || line.charAt(i) == '\t')) {
            i++;
        }
        if (i >= line.length()) {
            return false;
        }
        char c = line.charAt(i);
        return c >= '0' && c <= '9';
    }

    private static String fieldValue(String line, String key) {
        String full = key + "：";
        if (line.startsWith(full)) {
            return line.substring(full.length()).trim();
        }
        String half = key + ":";
        if (line.startsWith(half)) {
            return line.substring(half.length()).trim();
        }
        return null;
    }

    private static String fieldKey(String line) {
        if (fieldValue(line, "订单状态") != null) {
            return "O";
        }
        if (fieldValue(line, "物流状态") != null) {
            return "L";
        }
        if (fieldValue(line, "取件码") != null) {
            return "C";
        }
        if (fieldValue(line, "取件位置") != null) {
            return "P";
        }
        if (fieldValue(line, "承运") != null) {
            return "R";
        }
        if (fieldValue(line, "最新节点") != null) {
            return "N";
        }
        return "";
    }

    private static void applyFieldOnce(PackageInfo p, String line) {
        String v = fieldValue(line, "订单状态");
        if (v != null) {
            if (!p.seenOrderStatus) {
                p.seenOrderStatus = true;
                p.orderStatus = v;
            }
            return;
        }
        v = fieldValue(line, "物流状态");
        if (v != null) {
            if (!p.seenLogistics) {
                p.seenLogistics = true;
                p.logistics = v;
            }
            return;
        }
        v = fieldValue(line, "取件码");
        if (v != null) {
            if (!p.seenCode) {
                p.seenCode = true;
                p.code = v;
            }
            return;
        }
        v = fieldValue(line, "取件位置");
        if (v != null) {
            if (!p.seenPoint) {
                p.seenPoint = true;
                p.point = v;
            }
            return;
        }
        v = fieldValue(line, "承运");
        if (v != null) {
            if (!p.seenCarrier) {
                p.seenCarrier = true;
            }
            return;
        }
        v = fieldValue(line, "最新节点");
        if (v != null) {
            if (!p.seenNode) {
                p.seenNode = true;
                p.node = v;
            }
        }
    }

    private static boolean startsNewPackage(PackageInfo p, String line) {
        String key = fieldKey(line);
        if ("O".equals(key)) {
            return p.seenOrderStatus;
        }
        if ("L".equals(key)) {
            return p.seenLogistics;
        }
        if ("C".equals(key)) {
            return p.seenCode;
        }
        if ("P".equals(key)) {
            return p.seenPoint;
        }
        if ("R".equals(key)) {
            return p.seenCarrier;
        }
        if ("N".equals(key)) {
            return p.seenNode;
        }
        return false;
    }

    private static boolean hasAnyField(PackageInfo p) {
        return p.seenOrderStatus || p.seenLogistics || p.seenCode
                || p.seenPoint || p.seenCarrier || p.seenNode;
    }

    private static void mergeMissing(PackageInfo target, PackageInfo pre) {
        if (!target.seenOrderStatus) {
            target.seenOrderStatus = pre.seenOrderStatus;
            target.orderStatus = pre.orderStatus;
        }
        if (!target.seenLogistics) {
            target.seenLogistics = pre.seenLogistics;
            target.logistics = pre.logistics;
        }
        if (!target.seenCode) {
            target.seenCode = pre.seenCode;
            target.code = pre.code;
        }
        if (!target.seenPoint) {
            target.seenPoint = pre.seenPoint;
            target.point = pre.point;
        }
        if (!target.seenCarrier) {
            target.seenCarrier = pre.seenCarrier;
        }
        if (!target.seenNode) {
            target.seenNode = pre.seenNode;
            target.node = pre.node;
        }
    }

    private static void evaluatePicking(BlockInfo info) {
        boolean anyPickup = false;
        String chosenLocation = "";
        for (int i = 0; i < info.packages.size(); i++) {
            PackageInfo p = info.packages.get(i);
            if (!isPendingPackage(p)) {
                continue;
            }
            anyPickup = true;
            if (chosenLocation.length() == 0) {
                String point = p.point == null ? "" : p.point.trim();
                if (!isUnknownLocation(point)) {
                    chosenLocation = point;
                }
            }
        }
        info.pickup = anyPickup;
        info.pickupLocation = chosenLocation;
    }

    private static boolean isPendingPackage(PackageInfo p) {
        if (p == null) {
            return false;
        }
        String logistics = normalizeStatus(p.logistics);
        String order = normalizeStatus(p.orderStatus);
        String node = normalizeStatus(p.node);

        if (containsAny(logistics, FINAL_TERMS)
                || containsAny(order, FINAL_TERMS)
                || containsAny(node, FINAL_TERMS)) {
            return false;
        }
        if (containsAny(node, HARD_NEGATIVE_TERMS)) {
            return false;
        }

        // 明确物流状态优先；物流状态为空时才回退到明确订单状态。
        String status = logistics.length() > 0 ? logistics : order;
        if (hasUnnegatedTerm(status, STRONG_POSITIVE_TERMS)) {
            return true;
        }
        if (hasUnnegatedTerm(node, STRONG_POSITIVE_TERMS)) {
            return true;
        }
        if (containsAny(status, HARD_NEGATIVE_TERMS)) {
            return false;
        }
        if (!isValidPickupCode(p.code)) {
            return false;
        }
        if (hasUnnegatedTerm(status, WEAK_POSITIVE_TERMS)) {
            return true;
        }
        return hasUnnegatedTerm(node, WEAK_POSITIVE_TERMS);
    }

    private static String normalizeStatus(String raw) {
        String s = toHalfWidthLower(raw);
        StringBuilder sb = new StringBuilder(s.length());
        for (int i = 0; i < s.length(); i++) {
            char c = s.charAt(i);
            if (Character.isWhitespace(c) || Character.isSpaceChar(c)) {
                continue;
            }
            if (c == '(' || c == ')' || c == '[' || c == ']'
                    || c == '{' || c == '}' || c == '<' || c == '>'
                    || c == '【' || c == '】' || c == '「' || c == '」'
                    || c == '『' || c == '』' || c == '《' || c == '》'
                    || c == '〈' || c == '〉' || c == '〔' || c == '〕') {
                continue;
            }
            sb.append(c);
        }
        return sb.toString();
    }

    private static boolean containsAny(String s, String[] terms) {
        for (int i = 0; i < terms.length; i++) {
            if (s.indexOf(terms[i]) >= 0) {
                return true;
            }
        }
        return false;
    }

    private static boolean hasUnnegatedTerm(String s, String[] terms) {
        if (s == null || s.length() == 0) {
            return false;
        }
        for (int t = 0; t < terms.length; t++) {
            String term = terms[t];
            int from = 0;
            while (true) {
                int idx = s.indexOf(term, from);
                if (idx < 0) {
                    break;
                }
                if (!isNegatedBefore(s, idx)) {
                    return true;
                }
                from = idx + 1;
            }
        }
        return false;
    }

    private static boolean isNegatedBefore(String s, int index) {
        int start = Math.max(0, index - 6);
        String prefix = s.substring(start, index);
        for (int i = 0; i < NEGATION_CONTAINS.length; i++) {
            if (prefix.indexOf(NEGATION_CONTAINS[i]) >= 0) {
                return true;
            }
        }
        for (int i = 0; i < NEGATION_ENDINGS.length; i++) {
            if (prefix.endsWith(NEGATION_ENDINGS[i])) {
                return true;
            }
        }
        return false;
    }

    private static boolean isValidPickupCode(String raw) {
        if (raw == null) {
            return false;
        }
        String s = toHalfWidthLower(raw);
        StringBuilder ascii = new StringBuilder();
        for (int i = 0; i < s.length(); i++) {
            char c = s.charAt(i);
            if ((c >= 'a' && c <= 'z') || (c >= '0' && c <= '9')) {
                ascii.append(c);
            } else if (Character.isLetterOrDigit(c)) {
                return false;
            }
        }
        String code = ascii.toString();
        if (code.length() < 2 || code.length() > 32) {
            return false;
        }
        boolean hasDigit = false;
        boolean allZero = true;
        for (int i = 0; i < code.length(); i++) {
            char c = code.charAt(i);
            if (c >= '0' && c <= '9') {
                hasDigit = true;
                if (c != '0') {
                    allZero = false;
                }
            } else {
                allZero = false;
            }
        }
        return hasDigit && !allZero;
    }

    private static String toHalfWidthLower(String raw) {
        if (raw == null) {
            return "";
        }
        StringBuilder sb = new StringBuilder(raw.length());
        for (int i = 0; i < raw.length(); i++) {
            char c = raw.charAt(i);
            if (c == '\u3000') {
                c = ' ';
            } else if (c >= '\uFF01' && c <= '\uFF5E') {
                c = (char) (c - 0xFEE0);
            }
            if (c >= 'A' && c <= 'Z') {
                c = (char) (c + 32);
            }
            sb.append(c);
        }
        return sb.toString();
    }

    private static int resolvePlatform(String header, String firstLine, List<String> lines) {
        if (header != null && header.length() > 0) {
            int open = header.indexOf('【');
            int close = open >= 0 ? header.indexOf('】', open + 1) : -1;
            if (open >= 0 && close > open) {
                int rank = platformFromText(header.substring(open + 1, close));
                if (rank != PLATFORM_OTHER) {
                    return rank;
                }
            }
            int rank = platformFromText(header);
            if (rank != PLATFORM_OTHER) {
                return rank;
            }
        }
        String[] keys = {"平台", "商城", "渠道", "应用", "来源"};
        for (int l = 0; l < lines.size(); l++) {
            String line = lines.get(l);
            for (int k = 0; k < keys.length; k++) {
                String value = fieldValue(line, keys[k]);
                if (value != null && value.length() > 0) {
                    int rank = platformFromText(value);
                    if (rank != PLATFORM_OTHER) {
                        return rank;
                    }
                }
            }
        }
        if ((header == null || header.length() == 0) && firstLine.length() > 0) {
            int rank = platformFromText(firstLine);
            if (rank != PLATFORM_OTHER) {
                return rank;
            }
        }
        return PLATFORM_OTHER;
    }

    private static int platformFromText(String text) {
        if (text == null) {
            return PLATFORM_OTHER;
        }
        String s = toHalfWidthLower(text);
        int bestIndex = Integer.MAX_VALUE;
        int bestRank = PLATFORM_OTHER;
        for (int i = 0; i < PLATFORM_KEYWORDS.length; i++) {
            int idx = s.indexOf(PLATFORM_KEYWORDS[i]);
            if (idx >= 0 && (idx < bestIndex
                    || (idx == bestIndex && PLATFORM_VALUES[i] < bestRank))) {
                bestIndex = idx;
                bestRank = PLATFORM_VALUES[i];
            }
        }
        return bestRank;
    }

    private static String normalizeRaw(String raw) {
        if (raw == null) {
            return "";
        }
        String s = toHalfWidthLower(raw);
        StringBuilder sb = new StringBuilder(s.length());
        for (int i = 0; i < s.length(); i++) {
            char c = s.charAt(i);
            if (Character.isLetterOrDigit(c)) {
                sb.append(c);
            }
        }
        return sb.toString();
    }

    private static boolean isUnknownLocation(String raw) {
        String id = normalizeRaw(raw);
        if (id.length() == 0) {
            return true;
        }
        if (UNKNOWN_LOCATIONS.contains(id)) {
            return true;
        }
        return id.startsWith("未识别") || id.startsWith("未知取件")
                || id.startsWith("未知位置") || id.startsWith("暂无取件");
    }

    private static String normalizeLocation(String raw) {
        if (isUnknownLocation(raw)) {
            return "";
        }
        String t = normalizeRaw(raw);
        t = t.replace("中华人民共和国", "").replace("中国", "");
        t = t.replace("自治区", "").replace("自治州", "")
                .replace("自治县", "").replace("自治旗", "").replace("自治", "");
        t = t.replace("街道", "").replace("社区", "");
        t = t.replace("省", "").replace("市", "").replace("区", "")
                .replace("县", "").replace("镇", "").replace("乡", "").replace("旗", "");
        t = t.replace("号柜", "柜").replace("号架", "架").replace("号层", "层")
                .replace("号格", "格").replace("号门", "门").replace("号箱", "箱");
        return t;
    }

    private static LocationFeatures extractFeatures(String rawLocation) {
        String rawNorm = normalizeRaw(rawLocation);
        LocationFeatures features = new LocationFeatures();
        features.ids.addAll(extractAlnumIds(rawNorm));
        Matcher unitMatcher = UNIT_ID.matcher(rawNorm);
        while (unitMatcher.find()) {
            String kind = normalizeUnitKind(unitMatcher.group(2));
            String value = normalizeUnitValue(unitMatcher.group(1));
            addIdentifier(features.units, kind + "=" + value);
        }
        Matcher gateMatcher = GATE_NAME.matcher(rawNorm);
        while (gateMatcher.find()) {
            addIdentifier(features.gates, gateMatcher.group(1));
        }
        for (int i = 0; i < BRAND_TERMS.length; i++) {
            if (rawNorm.indexOf(BRAND_TERMS[i]) >= 0) {
                addIdentifier(features.brands, canonicalBrand(BRAND_TERMS[i]));
            }
        }
        if (containsAny(rawNorm, LOCKER_TERMS)) {
            addIdentifier(features.siteTypes, "locker");
        }
        if (containsAny(rawNorm, STATION_TERMS)) {
            addIdentifier(features.siteTypes, "station");
        }
        return features;
    }

    private static String normalizeUnitKind(String rawKind) {
        if ("栋".equals(rawKind) || "幢".equals(rawKind)
                || "座".equals(rawKind) || "楼".equals(rawKind)) {
            return "栋";
        }
        if ("门".equals(rawKind) || "侧".equals(rawKind)) {
            return "门";
        }
        return rawKind;
    }

    private static String canonicalBrand(String brand) {
        if ("中邮".equals(brand) || "ems".equals(brand)) {
            return "邮政";
        }
        return brand;
    }

    private static List<String> extractAlnumIds(String rawNorm) {
        List<String> ids = new ArrayList<String>();
        int i = 0;
        while (i < rawNorm.length()) {
            char c = rawNorm.charAt(i);
            if ((c >= 'a' && c <= 'z') || (c >= '0' && c <= '9')) {
                int j = i + 1;
                while (j < rawNorm.length()) {
                    char d = rawNorm.charAt(j);
                    if ((d >= 'a' && d <= 'z') || (d >= '0' && d <= '9')) {
                        j++;
                    } else {
                        break;
                    }
                }
                addIdentifier(ids, rawNorm.substring(i, j));
                i = j;
            } else {
                i++;
            }
        }
        return ids;
    }

    private static String normalizeUnitValue(String raw) {
        if (raw == null) {
            return "";
        }
        String v = toHalfWidthLower(raw);
        if (v.length() == 0) {
            return "";
        }
        char first = v.charAt(0);
        if ((first >= '0' && first <= '9') || (first >= 'a' && first <= 'z')) {
            return v;
        }
        String digits = "零一二三四五六七八九";
        int total = 0;
        int section = 0;
        int number = 0;
        boolean any = false;
        for (int i = 0; i < v.length(); i++) {
            char c = v.charAt(i);
            if (c == '零' || c == '〇') {
                any = true;
                continue;
            }
            int d = digits.indexOf(c);
            if (c == '两') {
                d = 2;
            }
            if (d >= 0) {
                number = d;
                any = true;
                continue;
            }
            int unit;
            if (c == '十') {
                unit = 10;
            } else if (c == '百') {
                unit = 100;
            } else if (c == '千') {
                unit = 1000;
            } else if (c == '万') {
                unit = 10000;
            } else {
                return v;
            }
            if (unit == 10000) {
                section += number;
                if (section == 0) {
                    section = 1;
                }
                total += section * 10000;
                section = 0;
            } else {
                if (number == 0) {
                    number = 1;
                }
                section += number * unit;
            }
            number = 0;
            any = true;
        }
        if (!any) {
            return v;
        }
        if (number > 0) {
            section += number;
        }
        return String.valueOf(total + section);
    }

    private static void addIdentifier(List<String> ids, String id) {
        if (id.length() > 0 && !ids.contains(id)) {
            ids.add(id);
        }
    }

    private static boolean identifiersCompatible(List<String> a, List<String> b) {
        if (a.isEmpty() || b.isEmpty()) {
            return true;
        }
        return a.containsAll(b) || b.containsAll(a);
    }

    private static boolean isSimilarLocation(String a, LocationFeatures featuresA,
                                             String b, LocationFeatures featuresB) {
        if (a.length() == 0 || b.length() == 0) {
            return false;
        }
        if (a.equals(b)) {
            return true;
        }
        if (hasConflictingFeatures(featuresA, featuresB)) {
            return false;
        }
        if (!identifiersCompatible(featuresA.ids, featuresB.ids)) {
            return false;
        }
        String shorter = a.length() <= b.length() ? a : b;
        String longer = a.length() <= b.length() ? b : a;
        if (shorter.length() >= 4 && longer.indexOf(shorter) >= 0) {
            return true;
        }
        Set<String> bigramsA = bigrams(a);
        Set<String> bigramsB = bigrams(b);
        if (bigramsA.isEmpty() || bigramsB.isEmpty()) {
            return false;
        }
        int common = 0;
        for (String gram : bigramsA) {
            if (bigramsB.contains(gram)) {
                common++;
            }
        }
        double dice = (2.0 * common) / (bigramsA.size() + bigramsB.size());
        return dice >= 0.80d;
    }

    private static boolean isCompatibleWithGroup(String norm, LocationFeatures features,
                                                 LocationGroup group) {
        if (!isSimilarLocation(norm, features, group.norm, group.features)) {
            return false;
        }
        for (int i = 0; i < group.memberFeatures.size(); i++) {
            LocationFeatures member = group.memberFeatures.get(i);
            if (hasConflictingFeatures(features, member)) {
                return false;
            }
            if (!identifiersCompatible(features.ids, member.ids)) {
                return false;
            }
        }
        return true;
    }

    private static boolean hasConflictingFeatures(LocationFeatures a, LocationFeatures b) {
        if (a == null || b == null) {
            return false;
        }
        if (unitsConflict(a.units, b.units)) {
            return true;
        }
        if (setsConflict(a.gates, b.gates)) {
            return true;
        }
        if (listsDisjoint(a.brands, b.brands)) {
            return true;
        }
        return listsDisjoint(a.siteTypes, b.siteTypes);
    }

    private static boolean unitsConflict(List<String> a, List<String> b) {
        if (a.isEmpty() || b.isEmpty()) {
            return false;
        }
        boolean sharedKind = false;
        for (int i = 0; i < a.size(); i++) {
            String kind = unitKind(a.get(i));
            String value = unitValue(a.get(i));
            for (int j = 0; j < b.size(); j++) {
                if (!kind.equals(unitKind(b.get(j)))) {
                    continue;
                }
                sharedKind = true;
                if (!value.equals(unitValue(b.get(j)))) {
                    return true;
                }
            }
        }
        return !sharedKind;
    }

    private static String unitKind(String token) {
        int eq = token.indexOf('=');
        return eq < 0 ? token : token.substring(0, eq);
    }

    private static String unitValue(String token) {
        int eq = token.indexOf('=');
        return eq < 0 ? "" : token.substring(eq + 1);
    }

    private static boolean setsConflict(List<String> a, List<String> b) {
        if (a.isEmpty() || b.isEmpty()) {
            return false;
        }
        for (int i = 0; i < a.size(); i++) {
            if (!b.contains(a.get(i))) {
                return true;
            }
        }
        for (int i = 0; i < b.size(); i++) {
            if (!a.contains(b.get(i))) {
                return true;
            }
        }
        return false;
    }

    private static boolean listsDisjoint(List<String> a, List<String> b) {
        if (a.isEmpty() || b.isEmpty()) {
            return false;
        }
        for (int i = 0; i < a.size(); i++) {
            if (b.contains(a.get(i))) {
                return false;
            }
        }
        return true;
    }

    private static Set<String> bigrams(String s) {
        Set<String> out = new HashSet<String>();
        for (int i = 0; i + 1 < s.length(); i++) {
            out.add(s.substring(i, i + 2));
        }
        return out;
    }
}
