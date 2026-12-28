package cn.qiqu.pilot;

import java.util.ArrayList;
import java.util.List;
import java.util.function.Function;

final class GroupOrder {
    static <T> java.util.List<T> arrange(java.util.List<T> groups, java.util.function.Function<T, String> label) {
        List<T> result = groups == null ? new ArrayList<T>() : new ArrayList<T>(groups);
        result.sort((a, b) -> Integer.compare(rank(a, label), rank(b, label)));
        return result;
    }

    private static <T> int rank(T group, Function<T, String> label) {
        String text = group == null || label == null ? null : label.apply(group);
        String s = text == null ? "" : text.trim();
        if (s.isEmpty() || s.equals("空") || s.contains("未知") || s.contains("未识别")
                || s.contains("无法识别") || s.contains("不详") || s.contains("待定") || s.contains("暂无")) {
            return 4;
        }
        if (s.contains("柜") || s.contains("丰巢") || s.contains("蜂巢")) {
            return 1;
        }
        if (s.contains("驿站") || s.contains("服务站") || s.contains("代收点")
                || s.contains("服务点") || s.contains("自提点") || s.contains("站点")) {
            return 2;
        }
        return 3;
    }
}
