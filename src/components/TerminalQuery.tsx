import { useState, useEffect, useRef } from "react";
import { invoke } from "@tauri-apps/api/core";
import { save } from "@tauri-apps/plugin-dialog";
import { writeFile, readFile } from "@tauri-apps/plugin-fs";
import {
    Layout,
    Input,
    Button,
    Table,
    message,
    Space,
    Tag,
    Form,
    Modal,
    Popconfirm,
    Drawer,
    Spin,
} from "antd";
import {
    SearchOutlined,
    FileExcelOutlined,
    EyeOutlined,
    PlusOutlined,
    DeleteOutlined,
    EditOutlined,
    CheckCircleOutlined,
    CloseCircleOutlined,
    HistoryOutlined,
} from "@ant-design/icons";
import type { ColumnsType } from "antd/es/table";
import * as XLSX from "xlsx";
import * as pdfjsLib from "pdfjs-dist";
import pdfWorker from "pdfjs-dist/build/pdf.worker.mjs?url";

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorker;

const { Sider, Content } = Layout;
const { TextArea } = Input;

interface ToolExtractionRecord {
    id: number;
    file_name: string;
    file_path: string;
    file_hash: string | null;
    tool_number: string | null;
    extraction_time: string | null;
    status: string | null;
    terminal: string | null;
}

interface ManualToolEntry {
    id: number;
    terminal: string;
    tool_number: string;
    wire_gauge: string | null;
    created_at: string;
}

interface QueryLog {
    id: number;
    query_time: string;
    username: string;
    terminals: string;
    result_count: number;
}

interface CombinedRecord {
    key: string;
    terminal: string;
    tool_number: string | null;
    file_name: string;
    file_path: string;
    extraction_time: string | null;
    source: "database" | "manual" | "not_found";
    manualEntries?: ManualToolEntry[];
    local_tool_number: string | null;
    match_status: "exists" | "not_exists";
}

function TerminalQuery() {
    const [inputText, setInputText] = useState("");
    const [results, setResults] = useState<CombinedRecord[]>([]);
    const [loading, setLoading] = useState(false);
    const [expandedRowKeys, setExpandedRowKeys] = useState<string[]>([]);
    const [modalVisible, setModalVisible] = useState(false);
    const [editingEntry, setEditingEntry] = useState<ManualToolEntry | null>(
        null
    );
    const [currentTerminal, setCurrentTerminal] = useState<string>("");
    const [form] = Form.useForm();

    // PDF preview state
    const [pdfDrawerVisible, setPdfDrawerVisible] = useState(false);
    const [pdfFile, setPdfFile] = useState<Uint8Array | null>(null);
    const [pdfFileName, setPdfFileName] = useState("");
    const [pdfLoading, setPdfLoading] = useState(false);
    const [numPages, setNumPages] = useState<number>(0);
    const [pdfDoc, setPdfDoc] = useState<any>(null);
    const [pdfError, setPdfError] = useState<string | null>(null);

    // Logs drawer state
    const [logsDrawerVisible, setLogsDrawerVisible] = useState(false);
    const [logs, setLogs] = useState<QueryLog[]>([]);
    const [logsLoading, setLogsLoading] = useState(false);

    const PdfPage = ({ pdfDoc, pageNumber, scale = 1.5 }: { pdfDoc: any; pageNumber: number; scale?: number }) => {
        const canvasRef = useRef<HTMLCanvasElement>(null);

        useEffect(() => {
            if (!pdfDoc || !canvasRef.current) return;

            const renderPage = async () => {
                try {
                    const page = await pdfDoc.getPage(pageNumber);
                    const canvas = canvasRef.current;
                    if (!canvas) return;

                    const viewport = page.getViewport({ scale });
                    canvas.height = viewport.height;
                    canvas.width = viewport.width;

                    const renderContext = {
                        canvasContext: canvas.getContext('2d')!,
                        viewport: viewport,
                    };

                    await page.render(renderContext).promise;
                } catch (err) {
                    console.error('Error rendering page:', err);
                }
            };

            renderPage();
        }, [pdfDoc, pageNumber, scale]);

        return (
            <canvas
                ref={canvasRef}
                style={{
                    maxWidth: '100%',
                    height: 'auto',
                    boxShadow: '0 2px 8px rgba(0,0,0,0.15)',
                    marginBottom: 16,
                }}
            />
        );
    };

    // Load local tool heads
    const loadLocalToolHeads = async (): Promise<Set<string>> => {
        try {
            const toolHeads: string[] = await invoke("get_local_tool_heads");
            const toolHeadsSet = new Set(toolHeads);
            return toolHeadsSet;
        } catch (err) {
            console.error("Failed to load local tool heads:", err);
            return new Set();
        }
    };

    const handleQuery = async () => {
        setLoading(true);

        try {
            // Reload local tool heads before each query to get the latest data
            const currentToolHeads = await loadLocalToolHeads();

            const terminalNumbers = inputText
                .split(/\n+/)
                .map((s) => s.trim())
                .filter((s) => s.length > 0);

            if (terminalNumbers.length === 0) {
                message.warning("请输入至少一个端子号");
                setLoading(false);
                return;
            }

            const dbRecords = await invoke<ToolExtractionRecord[]>(
                "query_terminals",
                {
                    toolNumbers: terminalNumbers,
                }
            );

            const manualRecords = await invoke<ManualToolEntry[]>(
                "get_manual_entries_batch",
                {
                    terminals: terminalNumbers,
                }
            );

            // Group manual entries by terminal
            const manualByTerminal = manualRecords.reduce((acc, entry) => {
                if (!acc[entry.terminal]) {
                    acc[entry.terminal] = [];
                }
                acc[entry.terminal].push(entry);
                return acc;
            }, {} as Record<string, ManualToolEntry[]>);

            // Group database records by terminal
            const recordsByTerminal = dbRecords.reduce((acc, record) => {
                const terminal = record.terminal || "";
                if (!acc[terminal]) {
                    acc[terminal] = [];
                }
                acc[terminal].push(record);
                return acc;
            }, {} as Record<string, ToolExtractionRecord[]>);

            // Create combined records - one row per terminal
            const combined: CombinedRecord[] = [];
            const foundTerminals = new Set([
                ...Object.keys(recordsByTerminal),
                ...Object.keys(manualByTerminal),
            ]);

            // Helper function to match tool numbers with local tool heads
            const matchToolNumbers = (toolNumber: string | null, toolHeadsSet: Set<string>): { local_tool_number: string | null; match_status: "exists" | "not_exists" } => {
                if (!toolNumber) {
                    return { local_tool_number: null, match_status: "not_exists" };
                }

                // Split by comma for multiple tool numbers
                const toolNumbers = toolNumber.split(",").map(tn => tn.trim()).filter(tn => tn);
                const matchedNumbers: string[] = [];

                for (const tn of toolNumbers) {
                    if (toolHeadsSet.has(tn)) {
                        matchedNumbers.push(tn);
                    }
                }

                if (matchedNumbers.length > 0) {
                    return {
                        local_tool_number: matchedNumbers.join(", "),
                        match_status: "exists"
                    };
                }

                return { local_tool_number: null, match_status: "not_exists" };
            };

            // Add found terminals
            foundTerminals.forEach((terminal) => {
                const dbRecs = recordsByTerminal[terminal] || [];
                const manualRecs = manualByTerminal[terminal] || [];

                if (dbRecs.length > 0) {
                    // Create a row for each database record
                    dbRecs.forEach((rec, index) => {
                        const matchResult = matchToolNumbers(rec.tool_number, currentToolHeads);
                        combined.push({
                            key: `terminal-${terminal}-${index}`,
                            terminal,
                            tool_number: rec.tool_number,
                            file_name: rec.file_name,
                            file_path: rec.file_path,
                            extraction_time: rec.extraction_time,
                            source: "database",
                            manualEntries: index === 0 ? manualRecs : [], // Only show manual entries on first row
                            local_tool_number: matchResult.local_tool_number,
                            match_status: matchResult.match_status,
                        });
                    });
                } else if (manualRecs.length > 0) {
                    combined.push({
                        key: `terminal-${terminal}`,
                        terminal,
                        tool_number: null,
                        file_name: "-",
                        file_path: "-",
                        extraction_time: null,
                        source: "manual",
                        manualEntries: manualRecs,
                        local_tool_number: null,
                        match_status: "not_exists",
                    });
                }
            });

            // Add missing terminals (not found in database or manual entries)
            terminalNumbers.forEach((terminal) => {
                if (!foundTerminals.has(terminal)) {
                    combined.push({
                        key: `terminal-${terminal}`,
                        terminal,
                        tool_number: null,
                        file_name: "-",
                        file_path: "-",
                        extraction_time: null,
                        source: "not_found",
                        manualEntries: [],
                        local_tool_number: null,
                        match_status: "not_exists",
                    });
                }
            });

            setResults(combined);

            const foundCount = combined.filter(
                (r) => r.source !== "not_found"
            ).length;
            const notFoundCount = combined.filter(
                (r) => r.source === "not_found"
            ).length;

            if (combined.length === 0) {
                message.info("未找到匹配的记录");
            } else {
                message.success(
                    `找到 ${foundCount} 个端子,未找到 ${notFoundCount} 个端子`
                );
            }
        } catch (err) {
            message.error(`查询失败: ${err}`);
            console.error(err);
        } finally {
            setLoading(false);
        }
    };

    const handlePreviewPDF = async (filePath: string, fileName: string) => {
        try {
            setPdfLoading(true);
            setPdfFileName(fileName);
            setPdfDrawerVisible(true);
            setPdfError(null);

            const fileData = await readFile(filePath);
            setPdfFile(fileData);

            const loadingTask = pdfjsLib.getDocument({ data: fileData });
            const pdf = await loadingTask.promise;
            setPdfDoc(pdf);
            setNumPages(pdf.numPages);
        } catch (err) {
            message.error(`打开PDF失败: ${err}`);
            console.error(err);
            setPdfError(String(err));
            setPdfDrawerVisible(false);
        } finally {
            setPdfLoading(false);
        }
    };

    const closePdfDrawer = () => {
        setPdfDrawerVisible(false);
        setPdfFile(null);
        setPdfFile(null);
        setPdfFileName("");
        setNumPages(0);
        setPdfDoc(null);
        setPdfError(null);
    };

    const loadLogs = async () => {
        setLogsLoading(true);
        try {
            const queryLogs: QueryLog[] = await invoke("get_query_logs", { limit: 100 });
            setLogs(queryLogs);
        } catch (err) {
            message.error(`加载日志失败: ${err}`);
            console.error(err);
        } finally {
            setLogsLoading(false);
        }
    };

    const openLogsDrawer = () => {
        setLogsDrawerVisible(true);
        loadLogs();
    };

    const closeLogsDrawer = () => {
        setLogsDrawerVisible(false);
    };

    const handleExportExcel = async () => {
        if (results.length === 0) {
            message.warning("没有数据可导出");
            return;
        }

        try {
            const excelData: any[] = [];

            results.forEach((record) => {
                excelData.push({
                    端子号: record.terminal,
                    工具头号: record.tool_number || "",
                    本地工具头号: record.local_tool_number || "无",
                    状态: record.match_status === "exists" ? "存在" : "不存在",
                    线径: "",
                    文件名: record.file_name,
                    提取时间: record.extraction_time || "",
                    来源:
                        record.source === "database"
                            ? "数据库"
                            : record.source === "manual"
                                ? "手动"
                                : "未找到",
                    _rowType: record.source,
                });

                record.manualEntries?.forEach((entry) => {
                    excelData.push({
                        端子号: `  └─ ${record.terminal}`,
                        工具头号: entry.tool_number,
                        本地工具头号: "",
                        状态: "",
                        线径: entry.wire_gauge || "",
                        文件名: "",
                        提取时间: entry.created_at,
                        来源: "手动维护",
                        _rowType: "manual_entry",
                    });
                });
            });

            const ws = XLSX.utils.json_to_sheet(
                excelData.map(({ _rowType, ...rest }) => rest)
            );

            // Apply colors and styles
            const range = XLSX.utils.decode_range(ws["!ref"] || "A1");

            // Style header row
            for (let C = range.s.c; C <= range.e.c; ++C) {
                const cellAddress = XLSX.utils.encode_cell({ r: 0, c: C });
                if (!ws[cellAddress]) continue;

                ws[cellAddress].s = {
                    fill: {
                        fgColor: { rgb: "4472C4" },
                    },
                    font: {
                        bold: true,
                        color: { rgb: "FFFFFF" },
                    },
                    alignment: {
                        horizontal: "center",
                        vertical: "center",
                    },
                };
            }

            // Style data rows
            for (let R = 1; R <= range.e.r; ++R) {
                const rowType = excelData[R - 1]?._rowType;
                const fillColor =
                    rowType === "database" || rowType === "manual"
                        ? "C6EFCE" // Light green
                        : rowType === "not_found"
                            ? "FFC7CE" // Light pink
                            : "FFFFFF"; // White for manual entries

                for (let C = range.s.c; C <= range.e.c; ++C) {
                    const cellAddress = XLSX.utils.encode_cell({ r: R, c: C });
                    if (!ws[cellAddress]) continue;

                    ws[cellAddress].s = {
                        fill: {
                            fgColor: { rgb: fillColor },
                        },
                        alignment: {
                            vertical: "center",
                        },
                        border: {
                            top: { style: "thin", color: { rgb: "D0D0D0" } },
                            bottom: { style: "thin", color: { rgb: "D0D0D0" } },
                            left: { style: "thin", color: { rgb: "D0D0D0" } },
                            right: { style: "thin", color: { rgb: "D0D0D0" } },
                        },
                    };
                }
            }

            // Set column widths
            ws["!cols"] = [
                { wch: 15 }, // 端子号
                { wch: 15 }, // 工具头号
                { wch: 18 }, // 本地工具头号
                { wch: 10 }, // 状态
                { wch: 12 }, // 线径
                { wch: 30 }, // 文件名
                { wch: 20 }, // 提取时间
                { wch: 12 }, // 来源
            ];

            const wb = XLSX.utils.book_new();
            XLSX.utils.book_append_sheet(wb, ws, "查询结果");

            // Generate buffer with cellStyles enabled
            const wbout = XLSX.write(wb, {
                bookType: "xlsx",
                type: "array",
                cellStyles: true, // Enable cell styles
            });

            // Show save dialog
            const timestamp = new Date()
                .toISOString()
                .replace(/[:.]/g, "-")
                .slice(0, 19);
            const filePath = await save({
                defaultPath: `端子工具头查询结果_${timestamp}.xlsx`,
                filters: [
                    {
                        name: "Excel文件",
                        extensions: ["xlsx"],
                    },
                ],
            });

            if (filePath) {
                await writeFile(filePath, new Uint8Array(wbout));
                message.success("导出成功");
            }
        } catch (err) {
            message.error(`导出失败: ${err}`);
            console.error(err);
        }
    };

    const handleAddManualEntry = (terminal: string) => {
        setCurrentTerminal(terminal);
        setEditingEntry(null);
        setModalVisible(true);
        form.resetFields();
    };

    const handleEditManualEntry = (entry: ManualToolEntry) => {
        setCurrentTerminal(entry.terminal);
        setEditingEntry(entry);
        setModalVisible(true);
        form.setFieldsValue({
            tool_number: entry.tool_number,
            wire_gauge: entry.wire_gauge,
        });
    };

    const handleModalOk = async () => {
        try {
            const values = await form.validateFields();

            if (editingEntry) {
                // Update existing entry
                await invoke("update_manual_entry", {
                    id: editingEntry.id,
                    toolNumber: values.tool_number,
                    wireGauge: values.wire_gauge || null,
                });
                message.success("更新成功");
            } else {
                // Add new entry
                await invoke("add_manual_tool_entry", {
                    terminal: currentTerminal,
                    toolNumber: values.tool_number,
                    wireGauge: values.wire_gauge || null,
                });
                message.success("添加成功");
            }

            setModalVisible(false);
            form.resetFields();
            setEditingEntry(null);
            handleQuery();
        } catch (err) {
            message.error(`操作失败: ${err}`);
        }
    };

    const handleDeleteManualEntry = async (id: number) => {
        try {
            await invoke("delete_manual_entry", { id });
            message.success("删除成功");
            handleQuery();
        } catch (err) {
            message.error(`删除失败: ${err}`);
        }
    };

    const handleOpenExcel = async () => {
        try {
            await invoke("open_excel_file");
            message.success("已打开Excel文件");
        } catch (err) {
            message.error(`打开失败: ${err}`);
        }
    };

    const expandedRowRender = (record: CombinedRecord) => {
        // Only show manual entries in the expanded view
        // Database tool numbers are already shown in the main row
        interface ExpandedEntry {
            id: string | number;
            tool_number: string;
            wire_gauge: string | null;
            created_at: string;
            source: string;
            isManual: boolean;
        }

        const allEntries: ExpandedEntry[] = [
            ...(record.manualEntries || []).map((entry) => ({
                id: entry.id,
                tool_number: entry.tool_number,
                wire_gauge: entry.wire_gauge,
                created_at: entry.created_at,
                source: "手动维护",
                isManual: true,
            })),
        ];

        const columns: ColumnsType<ExpandedEntry> = [
            {
                title: "工具头号",
                dataIndex: "tool_number",
                key: "tool_number",
                width: 150,
            },
            {
                title: "线径",
                dataIndex: "wire_gauge",
                key: "wire_gauge",
                width: 150,
                render: (text) => text || "-",
            },
            {
                title: "时间",
                dataIndex: "created_at",
                key: "created_at",
                width: 200,
            },
            {
                title: "来源",
                dataIndex: "source",
                key: "source",
                width: 120,
            },
            {
                title: "操作",
                key: "action",
                width: 150,
                render: (_, entry) =>
                    entry.isManual ? (
                        <Space>
                            <Button
                                type="link"
                                size="small"
                                icon={<EditOutlined />}
                                onClick={() =>
                                    handleEditManualEntry({
                                        id: entry.id as number,
                                        terminal: record.terminal,
                                        tool_number: entry.tool_number,
                                        wire_gauge: entry.wire_gauge,
                                        created_at: entry.created_at,
                                    })
                                }
                            >
                                编辑
                            </Button>
                            <Popconfirm
                                title="确定要删除这条记录吗?"
                                onConfirm={() => handleDeleteManualEntry(entry.id as number)}
                                okText="确定"
                                cancelText="取消"
                            >
                                <Button
                                    type="link"
                                    danger
                                    size="small"
                                    icon={<DeleteOutlined />}
                                >
                                    删除
                                </Button>
                            </Popconfirm>
                        </Space>
                    ) : (
                        <span style={{ color: "#999" }}>-</span>
                    ),
            },
        ];

        return (
            <div style={{ padding: "0 48px" }}>
                <div
                    style={{
                        marginBottom: 8,
                        display: "flex",
                        justifyContent: "space-between",
                        alignItems: "center",
                    }}
                >
                    <span style={{ fontWeight: 500 }}>
                        手动维护的工具头号 ({record.manualEntries?.length || 0})
                    </span>
                    <Button
                        type="primary"
                        size="small"
                        icon={<PlusOutlined />}
                        onClick={() => handleAddManualEntry(record.terminal)}
                    >
                        添加工具头号
                    </Button>
                </div>
                <Table
                    columns={columns}
                    dataSource={allEntries}
                    pagination={false}
                    rowKey="id"
                    size="small"
                    locale={{ emptyText: "暂无工具头号" }}
                />
            </div>
        );
    };

    const columns: ColumnsType<CombinedRecord> = [
        {
            title: "端子号",
            dataIndex: "terminal",
            key: "terminal",
            width: 150,
            fixed: "left",
        },
        {
            title: "工具头号",
            dataIndex: "tool_number",
            key: "tool_number",
            width: 150,
            render: (text) => {
                // 直接显示工具头号原始值，包括多个用逗号分隔的情况
                return text || "-";
            },
        },
        {
            title: "文件名",
            dataIndex: "file_name",
            key: "file_name",
            width: 250,
            render: (text, record) => {
                if (text === "-" || !record.file_path || record.file_path === "-") {
                    return text;
                }
                return (
                    <Space>
                        <span>{text}</span>
                        <Button
                            type="link"
                            size="small"
                            icon={<EyeOutlined />}
                            onClick={() => handlePreviewPDF(record.file_path, text)}
                        >
                            预览
                        </Button>
                    </Space>
                );
            },
        },
        {
            title: "提取时间",
            dataIndex: "extraction_time",
            key: "extraction_time",
            width: 180,
            render: (text) => text || "-",
        },
        {
            title: "来源",
            dataIndex: "source",
            key: "source",
            width: 100,
            render: (source) => {
                const config = {
                    database: { color: "green", text: "数据库" },
                    manual: { color: "orange", text: "手动" },
                    not_found: { color: "red", text: "未找到" },
                };
                const { color, text } = config[source as keyof typeof config];
                return <Tag color={color}>{text}</Tag>;
            },
        },
        {
            title: "本地工具头号",
            dataIndex: "local_tool_number",
            key: "local_tool_number",
            width: 150,
            render: (text) => text || "无",
        },
        {
            title: "状态",
            dataIndex: "match_status",
            key: "match_status",
            width: 80,
            align: "center" as const,
            render: (status: "exists" | "not_exists") => {
                if (status === "exists") {
                    return <CheckCircleOutlined style={{ color: "#52c41a", fontSize: 18 }} />;
                }
                return <CloseCircleOutlined style={{ color: "#ff4d4f", fontSize: 18 }} />;
            },
        },
    ];

    return (
        <Layout style={{ height: "100vh" }}>
            <Sider
                width={280}
                theme="light"
                style={{
                    padding: 16,
                    borderRight: "1px solid #f0f0f0",
                    overflow: "auto",
                }}
            >
                <h2 style={{ marginBottom: 16 }}>端子工具头查询</h2>

                <Form layout="vertical">
                    <Form.Item label="批量输入端子号 (每行一个)">
                        <TextArea
                            value={inputText}
                            onChange={(e) => setInputText(e.target.value)}
                            placeholder={"例如:\nA9900121\nA9900118\nA9900119"}
                            rows={15}
                            style={{ fontFamily: "monospace" }}
                        />
                    </Form.Item>

                    <Form.Item>
                        <Space direction="vertical" style={{ width: "100%" }}>
                            <Button
                                type="primary"
                                icon={<SearchOutlined />}
                                onClick={handleQuery}
                                loading={loading}
                                block
                            >
                                查询
                            </Button>
                            <Button
                                icon={<FileExcelOutlined />}
                                onClick={handleExportExcel}
                                disabled={results.length === 0}
                                block
                            >
                                导出Excel
                            </Button>
                            <Button
                            icon={<HistoryOutlined />}
                            onClick={openLogsDrawer}
                            block
                        >
                            查看日志
                        </Button>
                        <Button
                                icon={<EditOutlined />}
                                onClick={handleOpenExcel}
                                block
                            >
                                编辑本地工具头
                            </Button>
                        </Space>
                    </Form.Item>
                </Form>
            </Sider>

            <Content style={{ padding: 16, overflow: "auto" }}>
                <Table
                    columns={columns}
                    dataSource={results}
                    pagination={{
                        pageSize: 20,
                        showSizeChanger: true,
                        showTotal: (total) => `共 ${total} 条记录`,
                    }}
                    expandable={{
                        expandedRowRender,
                        expandedRowKeys,
                        onExpandedRowsChange: (keys) =>
                            setExpandedRowKeys(keys as string[]),
                        rowExpandable: (record) =>
                            Boolean(
                                !record.tool_number ||
                                (record.tool_number && record.tool_number.includes(",")) ||
                                (record.manualEntries && record.manualEntries.length > 0)
                            ),
                    }}
                    rowClassName={(record) =>
                        record.source === "not_found" ? "row-not-found" : ""
                    }
                    scroll={{ x: "max-content" }}
                    loading={loading}
                    locale={{ emptyText: "暂无数据,请先输入端子号并查询" }}
                />
            </Content>

            {/* Logs Drawer */}
            <Drawer
                title="查询日志"
                placement="right"
                width="40%"
                open={logsDrawerVisible}
                onClose={closeLogsDrawer}
            >
                <Spin spinning={logsLoading}>
                    <Table
                        columns={[
                            {
                                title: "查询时间",
                                dataIndex: "query_time",
                                key: "query_time",
                                width: 180,
                            },
                            {
                                title: "用户",
                                dataIndex: "username",
                                key: "username",
                                width: 150,
                            },
                            {
                                title: "端子号",
                                dataIndex: "terminals",
                                key: "terminals",
                                ellipsis: true,
                            },
                            {
                                title: "结果数",
                                dataIndex: "result_count",
                                key: "result_count",
                                width: 80,
                                align: "center" as const,
                            },
                        ]}
                        dataSource={logs}
                        rowKey="id"
                        pagination={{
                            pageSize: 10,
                            showSizeChanger: true,
                            showTotal: (total) => `共 ${total} 条记录`,
                        }}
                        locale={{ emptyText: "暂无日志" }}
                    />
                </Spin>
            </Drawer>

            {/* PDF Preview Drawer */}
            <Drawer
                title={
                    <div
                        style={{
                            display: "flex",
                            justifyContent: "space-between",
                            alignItems: "center",
                        }}
                    >
                        <span>PDF预览 - {pdfFileName}</span>
                        <Button
                            type="text"
                            icon={<CloseCircleOutlined />}
                            onClick={closePdfDrawer}
                        />
                    </div>
                }
                placement="right"
                width="50%"
                open={pdfDrawerVisible}
                onClose={closePdfDrawer}
                closable={false}
                styles={{ body: { padding: 0, backgroundColor: "#f5f5f5" } }}
            >
                {pdfLoading ? (
                    <div
                        style={{
                            display: "flex",
                            justifyContent: "center",
                            alignItems: "center",
                            height: "100%",
                        }}
                    >
                        <Spin size="large" tip="加载PDF中..." />
                    </div>
                ) : pdfFile ? (
                    <div
                        style={{
                            flex: 1,
                            overflow: "auto",
                            display: "flex",
                            flexDirection: "column",
                            alignItems: "center",
                            padding: 16,
                        }}
                    >
                        {pdfDoc ? (
                            Array.from({ length: numPages }, (_, i) => i + 1).map((pageNum) => (
                                <PdfPage key={pageNum} pdfDoc={pdfDoc} pageNumber={pageNum} />
                            ))
                        ) : (
                            <div style={{ textAlign: "center", padding: 50, color: "#999" }}>
                                暂无PDF内容
                            </div>
                        )}
                    </div>
                ) : pdfError ? (
                    <div
                        style={{
                            display: "flex",
                            justifyContent: "center",
                            alignItems: "center",
                            height: "100%",
                            color: "#ff4d4f",
                        }}
                    >
                        <div style={{ textAlign: "center" }}>
                            <p style={{ fontSize: 16, marginBottom: 8 }}>加载PDF失败</p>
                            <p style={{ fontSize: 12, color: "#999" }}>{pdfError}</p>
                        </div>
                    </div>
                ) : null}
            </Drawer>

            {/* Manual Entry Modal */}
            <Modal
                title={
                    editingEntry
                        ? `编辑工具头号 - ${currentTerminal}`
                        : `添加工具头号 - ${currentTerminal}`
                }
                open={modalVisible}
                onOk={handleModalOk}
                onCancel={() => {
                    setModalVisible(false);
                    form.resetFields();
                    setEditingEntry(null);
                }}
                okText={editingEntry ? "更新" : "添加"}
                cancelText="取消"
            >
                <Form form={form} layout="vertical">
                    <Form.Item
                        name="tool_number"
                        label="工具头号"
                        rules={[{ required: true, message: "请输入工具头号" }]}
                    >
                        <Input placeholder="例如: 70591" />
                    </Form.Item>

                    <Form.Item name="wire_gauge" label="线径">
                        <Input placeholder="例如: 0.5mm, AWG24" />
                    </Form.Item>
                </Form>
            </Modal>
        </Layout>
    );
}

export default TerminalQuery;
