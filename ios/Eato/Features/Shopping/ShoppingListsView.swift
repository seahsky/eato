import SwiftUI

struct ShoppingListsView: View {
    @Environment(SessionStore.self) private var session
    @State private var viewModel: ShoppingListsViewModel?

    var body: some View {
        Group {
            if let vm = viewModel {
                content(vm)
            } else {
                ProgressView()
            }
        }
        .task {
            if viewModel == nil { viewModel = ShoppingListsViewModel(api: session.api) }
            await viewModel?.load()
        }
        .navigationTitle("Shopping lists")
        .navigationBarTitleDisplayMode(.inline)
    }

    @ViewBuilder
    private func content(_ vm: ShoppingListsViewModel) -> some View {
        if let lists = vm.lists {
            if lists.isEmpty {
                EmptyState(
                    systemImage: "cart",
                    title: "No shopping lists yet",
                    message: "Connect Claude from the Me tab, then ask it to send a list to Eato."
                )
            } else {
                listContent(vm, lists: lists)
            }
        } else if let loadError = vm.loadError {
            EmptyState(
                systemImage: "exclamationmark.triangle",
                title: "Couldn't load shopping lists",
                message: loadError,
                action: ("Retry", { Task { await vm.load() } })
            )
        } else {
            ProgressView()
        }
    }

    private func listContent(_ vm: ShoppingListsViewModel, lists: [ShoppingListDTO]) -> some View {
        List {
            if let error = vm.actionError ?? vm.loadError {
                Text(error)
                    .font(Typography.caption)
                    .foregroundStyle(EatoColor.danger)
            }
            ForEach(lists) { list in
                Section {
                    ForEach(list.items) { item in
                        itemRow(vm, item: item)
                    }
                    .onDelete { indexSet in
                        let items = indexSet.map { list.items[$0] }
                        Task {
                            for item in items { await vm.delete(item) }
                        }
                    }
                } header: {
                    HStack {
                        Text(list.name)
                        Spacer()
                        Menu {
                            Button("Delete list", systemImage: "trash", role: .destructive) {
                                Task { await vm.delete(list) }
                            }
                        } label: {
                            Image(systemName: "ellipsis.circle")
                        }
                        .accessibilityLabel("Options for \(list.name)")
                    }
                }
            }
        }
        .refreshable {
            vm.actionError = nil
            await vm.load()
        }
    }

    private func itemRow(_ vm: ShoppingListsViewModel, item: ShoppingListItemDTO) -> some View {
        Button {
            vm.actionError = nil
            Task { await vm.setChecked(item, !item.checked) }
        } label: {
            HStack(spacing: Spacing.md) {
                Image(systemName: item.checked ? "checkmark.circle.fill" : "circle")
                    .foregroundStyle(item.checked ? EatoColor.sage : EatoColor.textTertiary)
                Text(item.name)
                    .strikethrough(item.checked)
                    .foregroundStyle(item.checked ? EatoColor.textTertiary : EatoColor.textPrimary)
                Spacer()
                if let quantity = item.quantity {
                    Text(quantity).foregroundStyle(EatoColor.textSecondary)
                }
            }
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(item.checked ? .isSelected : [])
    }
}
